# Cryptography

Design of identities, key handling, authentication, invitations and end-to-end encrypted messages (SPEC.md §9–§12).

**Status: draft, not reviewed.** SPEC.md §12 requires a review by someone other than the implementer before location sharing is enabled for real users. Until that review has happened, the project must not be described as secure or audited. The last section lists what the review should look at.

## Goals and threat model

Protect:

- **Positions:** only friends the sender authorized can read them, with the precision the sender chose. The server never sees coordinates.
- **Profiles** (display name, avatar): only friends can read them.
- **Friend keys:** a malicious server must not be able to substitute a friend's key without the users noticing.

Attackers considered:

- **Network:** TLS (mandatory) handles it. End-to-end encryption does not replace TLS.
- **Server, honest but curious or breached:** can read everything it stores and relays. It must learn no positions or profiles, and must not be able to forge, alter or replay messages undetected.
- **Server, actively malicious:** can additionally substitute keys during first contact, drop, delay or withhold messages, and lie about friendships. Key pinning and in-person verification limit what it can do; dropping and delaying cannot be prevented.
- **Other users:** cannot read messages for others, impersonate a friend, or reach someone without an invitation.

Out of scope (see "Known limitations"): a compromised device or browser (malware, XSS), traffic analysis by the server, and a friend who passes on what they legitimately received.

## Primitives and libraries

No custom algorithms. All primitives come from the browser's Web Crypto API and one small, Web-Crypto-only HPKE library.

| Purpose                      | Primitive                                                                                                                          | Implementation                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Identity signatures          | Ed25519 (RFC 8032)                                                                                                                 | Web Crypto `Ed25519`                                          |
| Public-key encryption        | HPKE (RFC 9180), Base and Auth mode, suite DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-128-GCM (`0x0020` / `0x0001` / `0x0001`) | `@hpke/core` (hpke-js), which uses only Web Crypto            |
| Hashes, fingerprints         | SHA-256, SHA-512                                                                                                                   | Web Crypto                                                    |
| Randomness                   | CSPRNG                                                                                                                             | `crypto.getRandomValues`, `crypto.randomUUID`; server: OS RNG |
| Server-side signature checks | Ed25519, strict verification                                                                                                       | Rust `ed25519-dalek` (`verify_strict`)                        |

HPKE is a standardized, analysed construction (RFC 9180) for exactly this use: encrypting a message to a recipient's public key, with associated data. Using it instead of combining X25519, a KDF and an AEAD by hand avoids the classic mistakes (nonce reuse, missing key binding).

Browser support: Web Crypto Ed25519 and X25519 are available in current Safari (iOS), Chrome/Android and Firefox. The app checks for them at start and explains that the browser is too old instead of falling back to weaker primitives.

### Encoding rules

- Bytes are encoded as base64url without padding in JSON, URLs and QR codes.
- Every signed or hashed structure starts with a **context string** (`event-map/<purpose>/v1`) followed by a zero byte, so a signature for one purpose can never be valid for another.
- Variable-length fields are length-prefixed (32-bit big-endian length). Fixed-length fields (UUIDs as 16 bytes, keys as 32 bytes, integers as 64-bit big-endian) are written as they are.
- Signatures cover these canonical bytes, never JSON text.

## Identity and keys

### Creation (on the device)

1. `identityId`: a random UUIDv4 (`crypto.randomUUID`, 122 random bits). The server rejects a duplicate.
2. A signing key pair: Ed25519.
3. An encryption key pair: X25519.
4. The user acknowledges that there is no recovery (SPEC.md §9) before anything is registered.
5. Registration with proof of possession (see "Authentication").

There is **no key rotation** in protocol version 1: an identity has exactly these two key pairs for its lifetime. A new key means a new identity.

### Public identity bundle and fingerprint

```
identityBundle = "event-map/identity/v1" 0x00 || identityId (16) || signingKey (32) || encryptionKey (32)
fingerprint    = SHA-256(identityBundle)
```

The fingerprint covers both public keys and the identity ID, so pinning a fingerprint pins all three. It is shown in the friend details as groups of base32 characters and feeds the safety number. QR codes and links carry per-invitation commitments instead (see "Friend connections").

### Storage on the device

- Private keys are Web Crypto `CryptoKey` objects stored in IndexedDB (structured clone). They are never put in `localStorage`, logs or error reports, and never sent to the server.
- The keys are generated **extractable**, because linking a second device copies them (SPEC.md §9, "Linked devices"). They are only exported inside the linking flow. Non-extractable keys would protect against a script exporting them, but a script running in the page (XSS) could use them to sign and decrypt anyway; the gain does not outweigh losing device linking. Content Security Policy is the main defence against script injection.
- Browsers may evict storage (iOS for sites not on the home screen). The app explains this before identity creation and recommends installing it to the home screen.

## Authentication

Challenge-response with the identity signing key (SPEC.md §9).

### Challenge

`POST /auth/challenge` → `{ challengeId, nonce, expiresAt }`. The nonce is 32 random bytes. A challenge:

- expires after 60 seconds,
- is consumed by the first attempt to use it, successful or not,
- is rate-limited per client address.

### Registration (first time)

`POST /auth/register` with `{ identityId, signingKey, encryptionKey, challengeId, signature }`, where

```
signature = Ed25519-Sign(signingKey,
  "event-map/register/v1" 0x00 || len(origin) || origin || nonce (32) || identityBundle)
```

The server verifies the signature with the submitted signing key (proof of possession), checks the challenge, rejects a known `identityId`, stores the public keys and opens a session. Registration is rate-limited per client address.

### Sign-in

`POST /auth/login` with `{ identityId, challengeId, signature }`, where

```
signature = Ed25519-Sign(signingKey,
  "event-map/login/v1" 0x00 || len(origin) || origin || nonce (32) || identityId (16))
```

The origin binds the signature to this site, so a signature obtained by another site is useless here.

### Sessions

- A session token is 32 random bytes in a cookie `__Host-session` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`). The server stores only its SHA-256.
- Sessions expire after 24 hours, or 2 hours without use, and the client signs in again automatically with a new challenge (it has the keys). Signing out, deleting the identity, and the server operator can revoke sessions.
- **CSRF:** state-changing requests need `SameSite=Strict`, an allowed `Origin` header and a custom header (`X-Event-Map: 1`), which a cross-site form cannot set. The WebSocket handshake checks the `Origin` and the session cookie.

## Friend connections

### Invitation tokens

- 32 random bytes, valid for 5 minutes, single use, invalidated on use. The server stores only SHA-256(token).
- Creating a new invitation invalidates the inviter's unredeemed ones (regenerate at any time).
- After redemption both sides have 10 minutes to confirm; then the unfinished invitation is dropped.
- Creation and redemption are rate-limited: a few redemptions per minute per identity, and a global limit on short-code redemptions (identities are cheap to create, so only a global limit bounds guessing).
- Tokens and commitments travel in the URL **fragment** (`#…`), which browsers do not send to servers. The client submits the token through the API.

### Commitments instead of fingerprints

QR codes and links do not carry the fingerprint, which never changes for an identity and would let anyone who sees two invitations link them (SPEC.md §10 forbids a permanent identifier in invitations). They carry a commitment to the identity bundle that is bound to the one invitation:

```
invitationCommitment = SHA-256("event-map/invitation/v1" 0x00 || token (32) || identityBundle)
responseCommitment   = SHA-256("event-map/invitation-response/v1" 0x00 || invitationId (16) || identityBundle)
```

The other side recomputes it from the bundle the server returns and the token or invitation ID it already has. A substituted bundle fails the check exactly as a substituted fingerprint would (second-preimage resistance of SHA-256). Someone who already knows an identity's public bundle (a friend, the server) can still test whether a given link belongs to it; someone who only sees links cannot connect them. Safety numbers still use the fingerprints.

### QR invitation (verified in both directions)

1. A creates an invitation and shows a QR code with `https://<origin>/#i=<token>.<invitationCommitmentA>`.
2. B scans it **in the app** and redeems the token. The server returns A's public bundle. B checks it against `invitationCommitmentA` and aborts on a mismatch. B pins A.
3. B shows a response QR code with `https://<origin>/#r=<invitationId>.<responseCommitmentB>`.
4. A scans it. A's client fetches B's bundle for that invitation, checks it against `responseCommitmentB`, pins B.
5. Both confirm. The friendship becomes active and **verified**.

Each side pinned the other's key from something it saw on the other's screen, so the server could not have substituted either key. The server marks the friendship key-verified when both clients report it (SPEC.md §11, condition 1); this flag only gates relaying. The actual protection is on the clients: they never encrypt to or accept messages from a key that is not pinned and verified.

Scanning never establishes a friendship by itself; both users confirm. No position is exchanged before.

### Link or short code (unverified until checked)

- **Link:** `#i=<token>.<invitationCommitmentA>.<code>` sent through a messenger. The short code is included so that a browser without the identity (for example Safari instead of the installed app on iOS) can show it for typing into the app. The commitment came through the same, possibly untrusted channel, so the result is unverified.
- **Short code:** 8 base32 characters (40 bits) that name the invitation for 5 minutes. Redemption is limited to a few attempts per minute per session and globally, which makes guessing a live code hopeless within its lifetime.

An unverified friendship exchanges no positions. Both clients show a **safety number**; the users compare it in person and both confirm:

```
safetyNumber = SHA-512("event-map/safety-number/v1" 0x00 || min(fpA, fpB) || max(fpA, fpB))
```

The first 60 bytes are split into 12 chunks of 5 bytes, each shown as a 5-digit number (chunk as a 40-bit integer mod 100000). Both sides see the same 60 digits. A substituted key changes them.

## Messages

### Location envelope

For each update, the sender's client builds one envelope per authorized recipient (SPEC.md §12, "Multiple recipients"): no group keys, no shared ciphertext.

1. **Payload** (JSON, inside the ciphertext): `{ version: 1, floorId, x, y, accuracyMeters, source, timestamp, sequence, sessionId }`, with the precision for this recipient applied **before** encryption. No raw sensor data.
2. **Header** (canonical bytes; its fields travel in the clear in the envelope for the server's checks, and the recipient rebuilds the bytes from them and the pinned fingerprints):
   ```
   header = "event-map/location/v1" 0x00 || protocolVersion (8) || senderId (16) || recipientId (16)
            || sessionId (16) || sequence (8) || timestamp (8) || retainUntil (8, 0 = none)
            || senderFingerprint (32) || recipientFingerprint (32)
   ```
3. **Encryption:** HPKE Base mode to the recipient's pinned X25519 key with `info = "event-map/location/v1"` and `aad = header`. `ciphertext = enc (32) || sealed payload`. A fresh ephemeral key per envelope.
4. **Signature:** `Ed25519-Sign(senderSigningKey, header || SHA-256(ciphertext))`.

The recipient:

1. rejects an unknown `protocolVersion` (no downgrade, no unversioned messages);
2. checks that `recipientId` is itself and both fingerprints match its own and the **pinned** sender fingerprint;
3. verifies the signature with the pinned signing key;
4. checks freshness: `now − timestamp ≤ 15 s` and `timestamp − now ≤ 5 s`, except for a held last known position, which must instead have `retainUntil ≥ now`;
5. checks ordering (below);
6. decrypts, and checks that `timestamp`, `sequence` and `sessionId` in the payload equal the header.

The AAD binds every header field into the AEAD, and the fingerprints in it bind the message to both identities: a ciphertext cannot be moved to another envelope, another sender or another recipient.

### Replay protection and ordering

- `sessionId`: random per app session (per device). `sequence`: starts at 1 per session and recipient and increases by one per update.
- The recipient remembers per sender the last `(sessionId, sequence, timestamp)`. It accepts a message of the same session only with a higher sequence, and a new session only with a timestamp later than the last accepted one. Replaying an old message or an old session therefore fails even within the freshness window.
- The server applies the same freshness and per-session sequence checks before relaying (already implemented in `apps/server`).

### Other encrypted messages

The same construction, with its own context string:

- **Profile** (`event-map/profile/v1`): display name and avatar, sent to each friend after the friendship is active. The server keeps the latest per friend pair and deletes it with the friendship.
- **Client state** (`event-map/client-state/v1`): pinned fingerprints, verification states, local labels and per-friend settings, synced between linked devices. Encrypted to the identity's own X25519 key and signed. A version counter in the header must increase; clients reject an older or equal version, so the server cannot roll back a key change by serving an old copy.

### Linking a device

1. The new device generates an ephemeral X25519 pair `N` and shows a QR code (or pairing code) with the pairing ID and `N.public`. Identity keys never appear in a QR code or URL.
2. The existing device scans it, generates its own ephemeral pair `E` and posts `E.public` to the pairing session.
3. Both show a 6-digit confirmation code from `SHA-256("event-map/link-code/v1" 0x00 || N.public || E.public)`. The user confirms that the codes match; a mismatch aborts. The camera-free path uses the same check.
4. The existing device warns that this gives the other device full control of the identity, then encrypts the transfer bundle with **HPKE Auth mode** (sender key `E`, recipient key `N`, `info = "event-map/link/v1"`). Auth mode proves to the new device that the bundle came from the `E` whose code it confirmed.
5. The new device stores the keys and signs in normally. The pairing session is deleted on use or after 2 minutes.

The bundle contains the private keys (PKCS #8), the pinned fingerprints with their verification states, the local labels and the per-friend settings.

## Key changes and revocation

- **Unexpected key change:** if the server ever returns a bundle for a pinned friend whose fingerprint differs from the pinned one, the client treats it as a possible attack: it stops sending to and accepting from that friend, shows a warning and requires verification in person again (a new QR exchange or the safety number). Since identities never rotate keys, a legitimate change means the friend made a new identity.
- **Removing a friend or revoking sharing:** the server deletes the friendship, permissions, held envelopes and the stored profile immediately and stops relaying. Clients delete the cached positions and, on removal, the pinned key. Positions already received cannot be recalled.
- **Lost device:** with a linked device, the identity keeps working, but the lost device holds the same keys and cannot be revoked individually (SPEC.md §9). The only remedy is a new identity.

## Protocol versioning

`protocolVersion = 1` in every envelope and `v1` in every context string. A client or server rejects any other version; there is no negotiation and no fallback to an older or unencrypted format. A future version gets new context strings, so signatures and ciphertexts of one version are never valid in another.

## Known limitations

- **No forward secrecy for recipients.** Envelopes are encrypted to the recipient's long-term X25519 key. Whoever obtains that private key can decrypt every envelope ever sent to it that they recorded. The ephemeral HPKE key gives forward secrecy only against compromise of the sender's keys. Mitigations: TLS protects envelopes in transit, and the server keeps no history (only the last envelope per pair, in memory, until `retainUntil`). A later version could add signed, rotating medium-term keys (like Signal's signed prekeys) for forward secrecy per rotation period.
- **No post-compromise security.** A stolen identity key stays useful until the user abandons the identity.
- **Signatures are not deniable.** A friend can prove to a third party that the sender sent a given position. HPKE Auth mode without signatures would be deniable but is not resistant to key-compromise impersonation; SPEC.md §12 asks for signatures. Open question for the review.
- **Metadata:** the server sees who is friends with whom, who sends to whom and when, message sizes, presence, IP addresses and how many devices an identity uses. It holds the timing of the last held envelope until its retention ends.
- **Invitations and known keys:** invitations carry per-invitation commitments, not the fingerprint, so they cannot be linked to each other. Whoever already knows an identity's public bundle (its friends, the server) can still check whether a link they see belongs to it.
- **First contact over a link or code** is trust-on-first-use until the safety numbers are compared, and exchanges no positions until then.
- **Compromised device or browser:** malware or injected script in the page can use the keys. Content Security Policy, no third-party scripts and no `eval` reduce the risk; they cannot remove it.
- **Withholding:** the server can drop or delay messages and hide that a friend is online. Clients show age and "last known" honestly, but cannot force delivery.
- **Storage eviction** loses the identity unless a linked device has it.

## Review checklist

The review should cover, at least:

1. The HPKE suite and modes, and the `info` / AAD bindings.
2. The canonical encodings and context strings (no ambiguity, no cross-purpose signatures).
3. The authentication flow, challenge lifetime and session handling, including CSRF.
4. The invitation flows: that neither the QR flow nor the safety number can be bypassed by a malicious server, and that the per-invitation commitments bind the bundle as strongly as the fingerprint did.
5. Replay and ordering rules on both client and server.
6. The decision to keep identity keys extractable for linking.
7. The open question on deniability (signatures versus HPKE Auth mode).
8. That the implementation matches this document (test vectors, negative tests).

Record the reviewer, date and findings here once it has happened.
