# Cryptography

Design of identities, key handling, authentication, invitations and end-to-end encrypted messages (SPEC.md §9–§12).

**Status: draft, revised after an AI review, not independently reviewed.** SPEC.md §12 requires a review by someone other than the implementer before location sharing is enabled for real users. An automated review (see "Review log") found problems that this version addresses, but it does not count as that review. Until a person has reviewed the design, the project must not be described as secure or audited.

Sections marked **(open)** need a decision; sections marked **(not built)** describe how something will work.

## Goals and threat model

Protect:

- **Positions:** only friends the sender authorized can read them, with the precision the sender chose. The server never sees coordinates.
- **Profiles** (display name, avatar): only verified friends can read them.
- **Friend keys:** a malicious server must not be able to substitute a friend's key without the users noticing.
- **The sender's choices:** who receives positions and how precisely is decided on the sender's device, never by the server.

Attackers considered:

- **Network:** TLS (mandatory) handles it. End-to-end encryption does not replace TLS.
- **Server, honest but curious or breached (data):** can read everything it stores and relays, including a database dump. It must learn no positions or profiles, and must not be able to forge, alter or replay messages undetected.
- **Server, actively malicious (relay):** can additionally substitute keys during first contact, drop, delay, withhold or fork messages, and lie about friendships and settings. Key pinning, in-person verification and device-held sharing settings limit what it can do; dropping and delaying cannot be prevented.
- **Whoever controls the code the browser runs:** the app is a web app, so the origin that serves the HTML, JavaScript and service worker can ship code that reads the keys. End-to-end encryption does **not** protect against this. See "Code delivery".
- **Other users and malicious friends:** cannot read messages for others, impersonate a friend, or reach someone without an invitation. A friend can send false positions about themselves (see "Validating received positions").
- **Stolen or seized phone:** see "Stolen or seized device".

Out of scope (see "Known limitations"): malware on the device, traffic analysis beyond what "Metadata" lists, and a friend who passes on what they legitimately received.

A short table of all threats, with mitigations and remaining risks, is at the end ("Threats, mitigations and remaining risks").

## Primitives and libraries

No custom algorithms. All primitives come from the browser's Web Crypto API and one small, Web-Crypto-only HPKE library.

| Purpose                      | Primitive                                                                                                                          | Implementation                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Identity signatures          | Ed25519 (RFC 8032)                                                                                                                 | Web Crypto `Ed25519`                                                             |
| Public-key encryption        | HPKE (RFC 9180), Base and Auth mode, suite DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-128-GCM (`0x0020` / `0x0001` / `0x0001`) | `@hpke/core` (hpke-js), which uses only Web Crypto                               |
| Hashes, fingerprints         | SHA-256, SHA-512                                                                                                                   | Web Crypto                                                                       |
| Randomness                   | CSPRNG                                                                                                                             | `crypto.getRandomValues`, `crypto.randomUUID`; server: `rand` (OS-seeded CSPRNG) |
| Server-side signature checks | Ed25519, strict verification                                                                                                       | Rust `ed25519-dalek` (`verify_strict`)                                           |

HPKE is a standardized, analysed construction (RFC 9180) for exactly this use: encrypting a message to a recipient's public key, with associated data. Using it instead of combining X25519, a KDF and an AEAD by hand avoids the classic mistakes (nonce reuse, missing key binding).

Before the first end-to-end code is written, check (review question Q2):

- that the X25519 KEM in the pinned `@hpke/core` version is the Web Crypto one, not a fallback to a JavaScript implementation;
- that it opens with a non-extractable private `CryptoKey` without calling `exportKey`;
- that it rejects an all-zero DH output (RFC 9180 §7.1.4).

Pin the exact version and review the library's diff on every upgrade.

Browser support: Web Crypto Ed25519 and X25519 are available in current Safari (iOS), Chrome/Android and Firefox. The app checks for them at start and explains that the browser is too old instead of falling back to weaker primitives.

### Signature verification

Ed25519 verification is not the same everywhere. Measured with the negative vectors in `packages/crypto/test-vectors/v1.json` (`ed25519Negative`, derived by `ed25519-negative.ts`) in December 2026:

| Vector                                          | Server (`verify_strict`) | Node 26 | Chrome 159  | Safari 27.2 (WebKit) |
| ----------------------------------------------- | ------------------------ | ------- | ----------- | -------------------- |
| `S + L` instead of `S` (malleable)              | rejects                  | rejects | rejects     | rejects              |
| mixed-order `R` (passes only with the cofactor) | rejects                  | rejects | rejects     | rejects              |
| identity point as key, `S = 0`                  | rejects                  | rejects | **accepts** | **accepts**          |
| key of order 8, `S = 0`                         | rejects                  | rejects | **accepts** | **accepts**          |
| identity key encoded as `y = p + 1`, `S = 0`    | rejects                  | rejects | **accepts** | rejects              |

A small-order key "verifies" a signature for any message, so whoever registers one could sign anything as it. The client therefore checks before Web Crypto (`packages/crypto/src/ed25519.ts`): the key and `R` must be canonical (`y < p`) and not one of the eight small-order points (the same list as libsodium's), and `S < L`. Every client then accepts exactly what the server accepts, whatever the engine. The client also never pins a friend whose signing key fails this check; the server refuses such keys at registration already, since registration is signed with the key. A non-canonical encoding of a point of large order would need its discrete logarithm to sign with, so no vector can exist for it; the client refuses it anyway.

### Encoding rules

- Bytes are encoded as base64url without padding in JSON, URLs and QR codes.
- Every signed or hashed structure starts with a **context string** (`event-map/<purpose>/v1`) followed by a zero byte, so a signature for one purpose can never be valid for another.
- Variable-length fields are length-prefixed (32-bit big-endian length). Fixed-length fields (UUIDs as 16 bytes, keys as 32 bytes, integers as 64-bit big-endian) are written as they are. Integers that travel as 32-bit values on the wire (`protocolVersion`, `sequence`) are widened to 64-bit big-endian in signed structures.
- Signatures cover these canonical bytes, never JSON text.
- A short decimal code taken from a hash (link confirmation code) is the first 4 bytes as a big-endian integer, mod 10^n, zero-padded.

## Identity and keys

### Creation (on the device)

1. `identityId`: a random UUIDv4 (`crypto.randomUUID`, 122 random bits). The server rejects a duplicate.
2. A signing key pair: Ed25519.
3. An encryption key pair: X25519.
4. The user acknowledges that there is no recovery (SPEC.md §9) before anything is registered.
5. **(not built)** A revocation certificate is created and offered for saving (see "Revoking an identity").
6. Registration with proof of possession (see "Authentication").

The identity keys never rotate in protocol version 1: an identity has exactly these two key pairs for its lifetime, and a new identity key means a new identity. Positions are not encrypted to the identity's X25519 key but to short-lived **location keys** signed by it (see "Location keys").

### Public identity bundle and fingerprint

```
identityBundle = "event-map/identity/v1" 0x00 || identityId (16) || signingKey (32) || encryptionKey (32)
fingerprint    = SHA-256(identityBundle)
```

The fingerprint covers both public keys and the identity ID, so pinning a fingerprint pins all three. It is shown in the friend details as groups of base32 characters and feeds the safety number. QR codes and links carry per-invitation commitments instead (see "Friend connections").

### Storage on the device

- Private keys are Web Crypto `CryptoKey` objects stored in IndexedDB (structured clone). They are never put in `localStorage`, logs or error reports, and never sent to the server.
- Pinned friends, their verification states, the names the user gave them, and the user's own sharing settings are stored in IndexedDB as well.
- Browsers may evict storage (iOS for sites not on the home screen). The app explains this before identity creation and recommends installing it to the home screen.

**Extractable identity keys (open).** SPEC.md §9 says the MVP links devices by copying the identity keys, which needs extractable keys. The cost is larger than the earlier draft said: a script running in the page once (injected script or a malicious build, see "Code delivery") can export the keys and use them later, offline and unnoticed, for as long as the identity exists. Non-extractable keys would limit such a script to the time it runs. Options:

1. **Keep copying (current SPEC).** Keys stay extractable; the document and PRIVACY.md say plainly that one malicious script means a lost identity.
2. **Per-device keys.** Each device has its own non-extractable keys, certified by the identity signing key; senders encrypt to every certified device. This also allows revoking a single lost device. More work, and the identity signing key still has to be copied or kept on one device.
3. **No linking in version 1.** Keys are non-extractable; a second device means a second identity.

Recommendation of the review: option 2, or option 3 if option 2 is too much for the event. This changes SPEC.md §9 and needs an explicit decision.

**App lock (optional, not built).** The user can set a passphrase. The private keys are then wrapped with a key derived from it (PBKDF2-SHA-256, at least 600,000 iterations, `wrapKey` with AES-KW), and the local friend names and sharing settings are encrypted with it. Without the passphrase, an unlocked or imaged phone gives up only public data.

## Authentication

Challenge-response with the identity signing key (SPEC.md §9).

### Challenge

`POST /auth/challenge` → `{ challengeId, nonce, expiresAt }`. The nonce is 32 random bytes. A challenge:

- expires after 60 seconds,
- is consumed by the first attempt to use it, successful or not,
- is rate-limited (see "Rate limits").

### Registration (first time)

`POST /auth/register` with `{ identityId, signingKey, encryptionKey, challengeId, signature }`, where

```
signature = Ed25519-Sign(signingKey,
  "event-map/register/v1" 0x00 || len(origin) || origin || nonce (32) || identityBundle)
```

The server verifies the signature with the submitted signing key (proof of possession), checks the challenge, rejects a known `identityId`, stores the public keys and opens a session.

When the server deletes an identity (inactivity, operator, or the user), it keeps a tombstone and accepts a later registration of that ID only with the same signing key, so nobody else can take over a known ID. The tombstone holds only `SHA-256("event-map/tombstone-id/v1" 0x00 || identityId)` and `SHA-256("event-map/tombstone-key/v1" 0x00 || identityId || signingKey)`: a database dump does not list deleted IDs or their keys, it can only confirm an ID one already knows. Tombstones go with all other data after the event. A client whose registration is refused with "taken" explains this and offers to create a new identity.

### Sign-in

`POST /auth/login` with `{ identityId, challengeId, signature }`, where

```
signature = Ed25519-Sign(signingKey,
  "event-map/login/v1" 0x00 || len(origin) || origin || nonce (32) || identityId (16))
```

The origin binds the signature to this site, so a signature obtained by another site is useless here.

### Sessions

- A session token is 32 random bytes in a cookie `__Host-session` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`). The server stores only its SHA-256. Removing the cookie uses the same attributes, since browsers ignore a `__Host-` cookie without `Secure`.
- Sessions expire after 24 hours, or 2 hours without use, and the client signs in again automatically with a new challenge (it has the keys). An open WebSocket counts as use. Signing out and deleting the identity end sessions; the operator ends all of them by restarting the server, which keeps sessions in memory only.
- **Revocation closes live connections:** a WebSocket belongs to the session it was opened with. When that session ends (sign-out, expiry, deletion), the server closes the socket at once or with its next cleanup, within a second. Other devices of the same identity keep their own sessions and connections.
- **CSRF:** state-changing requests need `SameSite=Strict`, an allowed `Origin` header and a custom header (`X-Event-Map: 1`), which a cross-site form cannot set. The WebSocket handshake checks the `Origin` and the session cookie.

### Rate limits

Identities are cheap, so limits per identity alone do not stop abuse, and a single global limit lets one person block everyone. Each limit therefore exists at three levels:

- per client address (IPv6 grouped by /64, and also by /56 and /48 with 4× and 16× the limit, so that rotating through the 65,536 /64s of an easily obtained /48 gains little), taken from the connection or, behind the reverse proxy, from the last entry of its forwarded-address header (`CLIENT_ADDRESS_HEADER`), which is the only one the proxy vouches for. The server keeps no addresses: a bucket is keyed by a hash of the address group with a random key that exists only in the running process, and is dropped once it has refilled (within a minute). Loopback connections without a forwarded address count only against the global ceiling;
- per identity, where there is one (invitation creation, redemption, new sessions; sessions are counted only after the signature was checked, so nobody else can use up an identity's sign-ins);
- a global ceiling as the last backstop, set high enough that reaching it needs many addresses.

This covers challenges, registration, sign-in, sign-out, deletion, invitation creation and redemption (`apps/server/src/limits.rs`). Registrations, anonymous challenges and sign-ins have separate ceilings, so that a flood of new identities cannot keep existing ones out: a client asks for a sign-in challenge with its identity ID, which counts against the sign-in ceiling while that identity has sign-in challenges left (20, then one a minute); after that, or for an unknown ID, it counts as anonymous, so knowing someone's ID gains nothing. The server holds at most 200,000 identities; registration fails beyond that. The limits per address are generous, because many people can share one address (mobile carriers, the event network). Short-code guessing is bounded by the global redemption ceiling; see "Link or short code".

Live connections (`apps/server/src/hub.rs`) are bounded so that one identity cannot tie up the relay: at most 6 open WebSocket connections per identity (a new one closes the one heard from longest ago) and 20,000 in all (more get `503`); messages per connection (10/s, bursts of 20) and per identity over all its connections (20/s, bursts of 40); and at most 64 envelopes per location message, one per recipient.

## Friend connections

### Invitation tokens

- 32 random bytes, valid for 5 minutes, single use, invalidated on use.
- **The client generates the token** and sends only `SHA-256(token)` when creating the invitation; the server never sees the token until someone redeems it, and then compares hashes. (Earlier drafts let the server generate it.)
- Creating a new invitation invalidates the inviter's unredeemed ones (regenerate at any time). Each identity has a cap on redeemed but unconfirmed invitations.
- After redemption both sides have 10 minutes to confirm; then the unfinished invitation is dropped.
- Creation and redemption are rate-limited (see "Rate limits").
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
2. B scans it **in the app** and redeems the token. The server returns A's public bundle. B checks it against `invitationCommitmentA` and aborts on a mismatch.
3. B accepts: B pins A and confirms. Only now does the server show B's bundle to A, so redeeming alone tells the inviter nothing about who opened a code or link. An opened link is redeemed only after the user taps Continue, because anyone can make a phone open a link.
4. B shows a response QR code with `https://<origin>/#r=<invitationId>.<responseCommitmentB>`.
5. A scans it. A's client fetches B's bundle for that invitation, checks it against `responseCommitmentB`, pins B and confirms. The friendship becomes active and **verified**.

Each side pinned the other's key from something it saw on the other's screen, so the server could not have substituted either key. The server marks the friendship key-verified when both clients report it (SPEC.md §11, condition 1); this flag only gates relaying. The actual protection is on the clients: they never encrypt to or accept messages from a key that is not pinned and verified.

This holds only if the QR code really came from the friend's own screen. The scanner also reads a forwarded screenshot, which travelled through the same untrusted channel as a link. The scanner therefore says "scan only from your friend's own phone, in person". **(Option)** The inviter's QR code changes every 30 seconds and the response must come within that window, which makes forwarding impractical.

Scanning never establishes a friendship by itself; both users confirm, the invitee first. No position is exchanged before.

### Link or short code (unverified until checked)

- **Link:** `#i=<token>.<invitationCommitmentA>.<code>` sent through a messenger. The short code is included so that a browser without the identity (for example Safari instead of the installed app on iOS) can show it for typing into the app. The commitment came through the same, possibly untrusted channel, so the result is unverified.
- **Short code:** 8 base32 characters (40 bits) that name the invitation for 5 minutes. With the global redemption ceiling, guessing a live code within its lifetime is hopeless (about 10⁻⁹ per code and window). Whoever redeems a code learns the inviter's identity ID and public keys. **(Option)** 10 characters (50 bits) would allow a 1000× higher global ceiling for the same guessing bound, so that one person cannot block redemptions for everyone.

An unverified friendship exchanges no positions and no profiles. Both clients show a **safety number**; the users compare it in person and both confirm:

```
safetyNumber = SHA-512("event-map/safety-number/v1" 0x00 || min(fpA, fpB) || max(fpA, fpB))
```

The first 60 bytes are split into 12 chunks of 5 bytes, each shown as a 5-digit number (chunk as a 40-bit integer mod 100000). Both sides see the same 60 digits. A substituted key changes them.

People tend to compare only the first groups, and a server that substitutes keys on both sides can search for keys that match the first few groups. Since the users are together anyway, the app offers the QR flow instead ("you are together: scan each other's code"), shows the safety number as a QR code that the other side can scan, and asks to compare all groups when comparing by eye.

### Re-adding a friend

If an invitation leads to an identity that is already pinned:

- **Same keys:** the pin and its verification state are kept.
- **Different keys:** the client refuses with a key-change warning. The user must remove the old friend explicitly and verify the new keys in person.

## Messages

### Sharing settings live on the sender's device

The global switch ("Stop sharing"), the per-friend share setting, the precision, "only while active" and the retention are stored on the sender's device and decided there. The client copies them to the server so that the server can enforce them as well (SPEC.md §11), but a value from the server never widens sharing or raises precision. If the server's copy differs from the device's, the client uploads its own value again and shows a warning. Linked devices share these settings only through the encrypted client state. Until the device's value is loaded, sharing is off.

### Location keys (not built)

Positions are encrypted to short-lived X25519 **location keys**, not to the identity key, so that a stolen key only reveals a limited period (forward secrecy per rotation period, SPEC.md §12):

```
locationKeyCert = "event-map/location-key/v1" 0x00 || identityId (16) || keyId (16)
                  || notAfter (8) || locationKey (32)
signature       = Ed25519-Sign(identitySigningKey, locationKeyCert)
```

- A device creates a new location key every 12 hours (`notAfter` = creation + 12 h + 1 h overlap) and uploads the certificate. Linked devices receive the private key inside the client state.
- Senders fetch the current certificate for each verified friend, check the signature with the pinned signing key and that `notAfter` is in the future, and encrypt to it. The server can withhold a certificate but cannot forge one.
- The recipient deletes a private location key when `notAfter` plus the longest retention ("until the event ends") has passed.
- The envelope header carries the `keyId`.

### Location envelope (not built)

For each update, the sender's client builds one envelope per authorized recipient (SPEC.md §12, "Multiple recipients"): no group keys, no shared ciphertext. "Authorized" and the precision come from the device's own settings (see above).

1. **Payload** (inside the ciphertext), a fixed binary layout so that the ciphertext length is the same for every position:
   ```
   payload = version (1) || floorIndex (2) || x (4, millimetres, signed) || y (4, millimetres, signed)
             || accuracyCentimetres (4) || source (1: 0 manual, 1 steps, 2 real) || flags (1)
             || timestamp (8) || sequence (8) || sessionId (16)
   ```
   `floorIndex` is the floor's index in the venue model the event publishes. The precision for this recipient is applied **before** encryption. No raw sensor data.
2. **Header** (canonical bytes; its fields travel in the clear in the envelope for the server's checks, and the recipient rebuilds the bytes from them and the pinned fingerprints):
   ```
   header = "event-map/location/v1" 0x00 || protocolVersion (8) || senderId (16) || recipientId (16)
            || sessionId (16) || sequence (8) || timestamp (8) || retainUntil (8, 0 = none)
            || keyId (16) || senderFingerprint (32) || recipientFingerprint (32)
   ```
3. **Encryption:** HPKE Base mode to the recipient's location key `keyId` with `info = "event-map/location/v1"` and `aad = header`. `ciphertext = enc (32) || sealed payload`. A fresh ephemeral key per envelope.
4. **Signature:** `Ed25519-Sign(senderSigningKey, header || SHA-256(ciphertext))`.

`sessionId` is a random UUID (version 4, 122 random bits, 16 bytes in the header) that the client draws once per app session and keeps across reconnects, with its sequence numbers going on. The client announces it in the first WebSocket message (`hello`), not in the URL, so that proxy logs cannot link the reconnects of one app session. The server binds it to the connection and refuses envelopes that carry another; it never assigns one, so it has no input to the replay rule.

While sharing, the client sends at a fixed interval whether or not the user moved, so that the server cannot tell when someone is walking.

The recipient:

1. rejects an unknown `protocolVersion` (no downgrade, no unversioned messages);
2. checks that `recipientId` is itself and both fingerprints match its own and the **pinned** sender fingerprint, and that it holds the location key `keyId`;
3. verifies the signature with the pinned signing key;
4. checks freshness and ordering (below);
5. decrypts, checks that `timestamp`, `sequence` and `sessionId` in the payload equal the header, and validates the payload (below).

The AAD binds every header field into the AEAD, and the fingerprints in it bind the message to both identities: a ciphertext cannot be moved to another envelope, another sender or another recipient.

### Freshness, replay and ordering

- `sequence` starts at 1 per session and recipient and increases by one per update.
- **Live:** `now − timestamp ≤ 15 s` and `timestamp − now ≤ 5 s`.
- **Held last known position:** an older envelope is accepted only if `retainUntil ≥ now`, `retainUntil ≠ 0`, and it is newer than anything accepted from that sender before. Whether an envelope counts as live or held follows from its age, never from a flag the server sets.
- The recipient keeps per sender, **in IndexedDB** so that it survives a reload: the newest accepted `timestamp`, and the `(sessionId, highest sequence)` of recent sessions. A message of a known session needs a higher sequence. A new session needs a `sessionId` not seen before and a `sequence` of 1; its timestamp may be up to 5 seconds older than the newest accepted one, so that a corrected clock does not lock a sender out.
- The server applies freshness and per-session sequence checks before relaying (already implemented in `apps/server`).

### Validating received positions

A friend's position is what their device claims. A malicious friend, or one with a compromised device, can send a false position ("I'm at the back exit") or hostile values. The recipient accepts a payload only if:

- the plaintext has exactly the payload length and `version` is 1;
- `floorIndex` names a floor of the venue model, and `x`, `y` lie within that floor's bounds plus a margin;
- `accuracyCentimetres` lies between 1 m and 1 km, and `source` and `flags` have known values.

The UI says that a friend's position is reported by their device.

### Profile (not built)

Display name and avatar, encrypted with the same construction to each friend's location key, with its own context `event-map/profile/v1` and header:

```
profileHeader = "event-map/profile/v1" 0x00 || senderId (16) || recipientId (16) || profileVersion (8)
                || keyId (16) || senderFingerprint (32) || recipientFingerprint (32)
```

- Sent only to friends whose key this device verified in person.
- No freshness check (profiles are stored); the recipient keeps the highest `profileVersion` it has seen and ignores lower ones, so the server cannot roll back a changed name.
- The server keeps the latest per friend pair and deletes it with the friendship.

### Client state (not built)

Pinned fingerprints, verification states, local names, the sharing settings and the current private location keys, synced between linked devices. Encrypted to the identity's own X25519 key with context `event-map/client-state/v1`, and signed.

- **Changes are per entry,** each with the device that made it and that device's counter (a version vector in the signed header). Devices merge entries by these counters, so concurrent edits on two devices do not overwrite each other.
- **Security-relevant states are sticky:** "key changed", "removed" and "verification withdrawn" are never undone by a merge, only by a new verification in person.
- **Rollback:** a device rejects a state whose vector is older than one it has seen. A new device receives the current vector inside the linking bundle.
- **Limitation:** the server can delay or withhold a newer state, or show two devices different states. The Devices screen shows a short hash of the current state so the user can compare devices.

### Linking a device (not built)

The confirmation code is a short authentication string. It is only safe if each side commits to its key before seeing the other's; otherwise a server in the middle can try about a million keys until the codes match, and on the camera-free path receive the identity keys. The flow therefore commits first:

1. The new device generates an ephemeral X25519 pair `N` and a random 32-byte `rN`. It shows a QR code with the pairing ID, `N.public` and `rN`, or a pairing code for the camera-free path. Identity keys never appear in a QR code or URL.
2. The existing device generates an ephemeral pair `E` and a random 32-byte `rE`, and posts only `commitE = SHA-256("event-map/link-commit/v1" 0x00 || E.public || rE)`.
3. Only after the commitment is stored does the server release `N.public` (and on the camera-free path `rN`) to the existing device, and `commitE` to the new device.
4. The existing device opens `E.public` and `rE`. The new device checks them against `commitE`.
5. Both compute `code = SHA-256("event-map/link-code/v1" 0x00 || N.public || E.public || rN || rE)` as 6 digits. **The user types the code shown on the new device into the existing device** (instead of only confirming that two codes match). One attempt per pairing: a wrong code ends the pairing on both sides.
6. The existing device says that the new device must be in the user's hands now, that it gets full control of the identity, then encrypts the transfer bundle with **HPKE Auth mode** (sender key `E`, recipient key `N`, `info = "event-map/link/v1"`).
7. The new device stores the keys and signs in normally. The pairing session is deleted on use or after 2 minutes.

The bundle contains the private keys (PKCS #8), the current client state and its version vector.

Every device lists the identity's linked devices and the date of the last link, so a device added by phishing ("scan this to get the schedule") becomes visible.

## Key changes and revocation

- **Unexpected key change:** if the server ever returns a bundle for a pinned friend whose fingerprint differs from the pinned one, the client treats it as a possible attack: it stops sending to and accepting from that friend, shows a warning and requires verification in person again (a new QR exchange or the safety number). Since identities never rotate keys, a legitimate change means the friend made a new identity.
- **Removing a friend or revoking sharing:** the server deletes the friendship, permissions, held envelopes and the stored profile immediately and stops relaying. Clients delete the cached positions and, on removal, the pinned key. Positions already received cannot be recalled.
- **Lost device:** with a linked device, the identity keeps working, but the lost device holds the same keys and cannot be revoked individually while keys are copied (see "Extractable identity keys"). The remedy is to revoke the identity and create a new one.

### Revoking an identity (not built)

At creation, the app makes a revocation certificate:

```
revocation = Ed25519-Sign(identitySigningKey, "event-map/revoke/v1" 0x00 || identityBundle)
```

The user saves it as a QR code or file, away from the phone (a linked device also has it). Presenting it to `POST /auth/revoke` deletes the identity on the server, closes its sessions, and sends each friend a revocation notice that their clients check against the pinned signing key; they then stop sending to it and show that the identity was revoked. The certificate reveals nothing but the public bundle, so storing it carelessly only risks someone revoking the identity.

### Stolen or seized device

Whoever has the unlocked phone, or an image of its storage, gets the private keys, all pinned friends with the names the user gave them (often real names, which turns the server's pseudonymous friend graph into a named one) and the current position. They can read friends' positions and impersonate the user until the identity is revoked (with the revocation certificate or a linked device) or each friend removes it. Location keys limit what recorded envelopes from earlier periods reveal. The optional app lock protects keys and names while the app is locked.

## Code delivery

The server that delivers the app (HTML, JavaScript, service worker) can deliver code that reads the keys. A breached or malicious operator, or someone who compromised the build, the hosting or a dependency, could ship such code once, collect the keys of everyone who opens the app, and revert. Browsers fetch a new service worker at least once a day, and a service worker cannot refuse its own update.

End-to-end encryption protects positions against a breached database, a recorded relay and a curious operator. It does not protect against whoever controls the code. Mitigations:

- **Separate hosting:** the static app is served from its own origin, which hosts nothing else, by different infrastructure than the relay, so a breach of the relay alone cannot change the code.
- **Reproducible builds:** every release publishes SHA-256 hashes of all assets and of `sw.js`, from a signed release tag. The About screen shows the running build's hash so that technical users can compare.
- **Strict headers**, generated with every build (`apps/web/security-headers`): the build writes them to `apps/web/.output/security-headers.json` for the host to send, and puts the policy into every page as a `<meta>` tag as well, so that it also holds for pages the service worker serves and on a host that forgets the header:
  - `Content-Security-Policy: default-src 'none'; script-src 'self' 'sha256-…'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types vue event-map` (the hash is that of Nuxt's inline runtime config, which changes with every build; the meta tag leaves out `frame-ancestors`, which browsers ignore there). The only Trusted Types policies are Vue's and the app's own, which admits the service worker URL and nothing else. Zod runs without generated code (`jitless`);
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`;
  - `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`;
  - `Permissions-Policy` allowing camera, motion sensors and geolocation only for the app itself, and no microphone, payment, USB or screen capture.
  - The relay's own responses carry `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `nosniff`, `no-referrer` and `Cache-Control: no-store`; HSTS for it comes from the reverse proxy.
- **Dependencies:** pinned versions with lockfile integrity, and a review of the diff of crypto-relevant packages on every upgrade.
- **No development code in releases:** CI builds the production web app and the release server and runs `scripts/check-release.ts`, which fails if the web output contains `dev-unencrypted-v1` or `/dev/identities` (the simulator) or if the server was built with `dev-auth`. The same check runs on whatever is deployed. A server without `dev-auth` rejects envelopes whose ciphertext decodes to the development format (`{"format":"dev-…`). The end-to-end receive path never falls back to the development decoder.
- **Limiting the damage:** location keys (forward secrecy), and non-extractable keys if chosen (see "Extractable identity keys").

## Protocol versioning

`protocolVersion = 1` in every envelope and `v1` in every context string. A client or server rejects any other version; there is no negotiation and no fallback to an older or unencrypted format. A future version gets new context strings, so signatures and ciphertexts of one version are never valid in another.

## Known limitations

- **Code delivery:** whoever controls the code the browser runs can read the keys (see "Code delivery").
- **Stolen or seized phone:** gives up the keys, friends' local names and the current position, until the identity is revoked or the app lock is used (see "Stolen or seized device").
- **Forward secrecy only per location-key period.** Whoever obtains a private location key can decrypt envelopes to it that they recorded, for up to 13 hours plus retention. Whoever obtains the identity keys can impersonate the user and read the client state, which holds the current location keys, but not envelopes to deleted location keys.
- **No post-compromise security.** A stolen identity key stays useful until the identity is revoked.
- **Signatures are not deniable (decided).** A friend can prove to a third party that the sender sent a given position. Without signatures (HPKE Auth mode), whoever stole a recipient's key could show the recipient fake positions "from" any friend, for example to send them somewhere. Signatures stay; a deniable scheme would need a different key exchange and a new protocol version.
- **A friend's position is a claim** by their device and can be false.
- **Device linking** gives full control of the identity; a linked device cannot be revoked on its own while keys are copied. Someone tricked into linking an attacker's device ("scan this") loses the identity; the device list makes this visible.
- **Metadata:** the server sees who is friends with whom, who sends to whom and when (constant cadence while sharing hides movement but not sharing itself), the number of recipients, presence, IP addresses, retention choices (`retainUntil`) and how many devices an identity uses. A database dump reveals the friend graph by ID, settings, public keys and the day of last sign-in, but no names.
- **Invitations and known keys:** invitations carry per-invitation commitments, not the fingerprint, so they cannot be linked to each other. Whoever already knows an identity's public bundle (its friends, the server) can still check whether a link they see belongs to it. Whoever redeems a short code learns the inviter's ID and public keys.
- **First contact over a link or code** is trust-on-first-use until the safety numbers are compared, and exchanges no positions or profiles until then.
- **Malware and injected script** in the page can use the keys while it runs, and export them if keys are extractable. CSP, no third-party scripts and no `eval` reduce the risk; they cannot remove it.
- **Withholding and forking:** the server can drop or delay messages, hide that a friend is online, and delay sync between linked devices. Clients show age and "last known" honestly, but cannot force delivery.
- **Availability:** rate limits make blocking sign-in or invitations for everyone harder, not impossible.
- **Storage eviction** loses the identity unless a linked device has it.

## Threats, mitigations and remaining risks

SPEC.md §15 asks for each threat to be listed with its mitigation and remaining risk.

| Threat                                      | Mitigation                                                                                                                | Remaining risk                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Network attacker                            | TLS, HSTS                                                                                                                 | none beyond TLS                                                  |
| Breached database or recorded relay traffic | End-to-end encryption, location keys, no history                                                                          | metadata (see above)                                             |
| Malicious relay substituting keys           | Commitments, QR flow, safety numbers, pinning                                                                             | trust-on-first-use until verified                                |
| Malicious relay changing sharing settings   | Settings decided on the sender's device                                                                                   | none for content; it can still withhold                          |
| Malicious relay in device linking           | Commit-before-reveal, typed code, one attempt                                                                             | user linking a device that is not theirs                         |
| Malicious or breached code delivery         | Separate hosting, reproducible builds, CSP, location keys                                                                 | keys readable by such code                                       |
| Supply chain (npm, crates, build)           | Pinned versions, lockfile integrity, diff review, reproducible builds                                                     | a compromised dependency acts like malicious code delivery       |
| Development features in production          | CI check, server rejects development payloads, `dev-auth` off                                                             | none if the checks run                                           |
| Injected script (XSS)                       | CSP with Trusted Types, no `v-html` or `eval`, own origin                                                                 | key use while it runs; export if keys are extractable            |
| Stolen or seized phone                      | Revocation certificate, optional app lock, location keys                                                                  | full access until revoked when not locked                        |
| Device-linking phishing                     | Typed code, warning, visible device list                                                                                  | a user who ignores the warning                                   |
| Malicious friend                            | Positions are validated and labelled as claims                                                                            | false positions about themselves                                 |
| Guessing short codes                        | 40-bit codes, global redemption ceiling, 5-minute lifetime                                                                | about 10⁻⁹ per code and window; an unverified friendship at most |
| Flooding (sign-in, invitations)             | Limits per address, per identity and global                                                                               | a large botnet                                                   |
| Fake posters or look-alike sites            | The in-app scanner ignores the origin in a scanned code and only redeems invitations with this app's server; HSTS preload | users who open a look-alike site in the browser                  |
| Operator logs                               | No tokens, IDs, ciphertexts or positions in logs                                                                          | IP addresses in the proxy's logs                                 |
| Camera misuse                               | Camera only for QR scanning, only while the scanner is open                                                               | none known                                                       |

## Review checklist

A review should cover, at least:

1. The HPKE suite and modes, and the `info` / AAD bindings.
2. The canonical encodings and context strings (no ambiguity, no cross-purpose signatures).
3. The authentication flow, challenge lifetime and session handling, including CSRF.
4. The invitation flows: that neither the QR flow nor the safety number can be bypassed by a malicious server, and that the per-invitation commitments bind the bundle as strongly as the fingerprint did.
5. Replay and ordering rules on both client and server.
6. The decision on extractable identity keys and device linking.
7. Signatures versus deniability.
8. That the implementation matches this document (test vectors, negative tests).
9. The commit-before-reveal linking flow, location keys and the client-state merge, which are new since the first draft.

## Review log

### 2026-12-15: automated review (Claude, AI)

Not an independent review in the sense of SPEC.md §12. Read the design, SPEC.md, PRIVACY.md and the existing code; ran nothing. 1 critical, 4 high, 11 medium, 13 low findings and 4 questions. The QR flow and commitments, encodings and context strings, HPKE use, sign-in and session cookie, CSRF protection, and the server's replay and authorization checks held up.

"Design" means this document was changed; "code" lists work in the existing code that the design now requires.

| #   | Severity | Finding                                                                                         | Status                                                                              |
| --- | -------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A1  | critical | Link confirmation code could be ground by the server; camera-free path leaked the identity keys | Design: commit-before-reveal, typed code, one attempt                               |
| A2  | high     | The server that delivers the code can read the keys; not stated                                 | Design: "Code delivery", limitations, threat table. PRIVACY.md still to update      |
| A3  | high     | Sharing settings came from the server                                                           | Design: settings live on the device. Code: done (C1)                                |
| A4  | high     | Stolen phone: no protection at rest, no remote revocation                                       | Design: revocation certificate, optional app lock, limitations                      |
| A5  | medium   | Forward-secrecy mitigation did not apply to the attacker                                        | Design: signed location keys rotated every 12 h                                     |
| A6  | medium   | Cost of extractable keys understated                                                            | Design: cost stated; **decision open** (copy, per-device keys, or no linking in v1) |
| A7  | medium   | Client-state sync: withholding, forking, concurrent edits                                       | Design: per-entry version vectors, sticky states, state hash on the Devices screen  |
| A8  | medium   | Ciphertext length and timing leak floor, source and movement                                    | Design: fixed binary payload, constant cadence                                      |
| A9  | medium   | Profiles went to unverified friends; no versioning                                              | Design: verified friends only, `profileVersion`                                     |
| A10 | medium   | Linking phishing, invisible extra devices                                                       | Design: typed code, warning, device list                                            |
| A11 | medium   | Global rate limits allow blocking everyone; document claimed per address                        | Design: "Rate limits". Code: C3, C5                                                 |
| A12 | medium   | Threats required by SPEC.md §15 missing                                                         | Design: threat table                                                                |
| A13 | low      | Replay state not persistent; server-set `held` flag trusted                                     | Design: persistent high-water mark, held by age only                                |
| A14 | low      | Safety numbers only as strong as the comparison                                                 | Design: offer QR flow, safety number as QR, compare all groups                      |
| A15 | low      | Integer widths, code derivation, `sessionId` source unspecified                                 | Design: encoding rules, client-chosen `sessionId`. Code: done                       |
| A16 | low      | Strict time order locks out devices with fast clocks                                            | Design: new sessions by unseen `sessionId`, 5 s tolerance                           |
| A17 | low      | Received payloads not validated                                                                 | Design: "Validating received positions"                                             |
| A18 | low      | "Server stores only SHA-256(token)" misleading                                                  | Design: client generates the token. Code: done                                      |
| A19 | low      | Identity IDs can be taken over after deletion                                                   | Design: tombstone with the signing key. Code: done (hashed)                         |
| A20 | low      | A forwarded QR screenshot counts as in person                                                   | Design: scanner hint, optional rotating QR                                          |
| Q1  | question | Deniability                                                                                     | Decided: keep signatures                                                            |
| Q2  | question | `@hpke/core` with non-extractable X25519 keys                                                   | Open: check before writing end-to-end code                                          |
| Q3  | question | Re-adding a friend after server data loss                                                       | Design: "Re-adding a friend"                                                        |
| C1  | high     | `useSharing` takes the audience and global switch from the server                               | Code: done; linked devices not built yet                                            |
| C2  | medium   | No CSP, HSTS or other security headers                                                          | Code: done; the host must send the generated headers (no deployment yet)            |
| C3  | medium   | Authentication rate limit is global only                                                        | Code: done (per address, per identity for sessions, global ceiling)                 |
| C4  | medium   | WebSockets survive sign-out, expiry and revocation                                              | Code: done; operator revocation is a restart (sessions live in memory)              |
| C5  | low      | Invitation creation not rate-limited; linear scans under the global lock                        | Code: done                                                                          |
| C6  | low      | Re-inviting a friend overwrites the pinned key                                                  | Code: done                                                                          |
| C7  | low      | Development payload could reach production                                                      | Code: done                                                                          |
| C8  | low      | `sessionId` is assigned by the server                                                           | Code: done                                                                          |
| C9  | low      | Cookie removal lacks `Secure`, so browsers ignore it                                            | Code: done                                                                          |
| C10 | question | Ed25519 strictness differs between browsers                                                     | Code: done (negative vectors, strict client checks)                                 |

The full review text is not kept in the repository; this table and the changes above are its record.

### Independent review

Not yet done. Record the reviewer, date and findings here.
