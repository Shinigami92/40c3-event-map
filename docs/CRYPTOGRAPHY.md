# Cryptography

The design to review: identities and keys, sign-in, friend connections, and end-to-end encrypted positions and profiles (SPEC.md §9–§12). Server and web hardening that is not cryptography (rate limits, connection limits, security headers, release checks) is in [HARDENING.md](HARDENING.md).

**Status: the design and the built code are independently reviewed, for 40C3.** SPEC.md §12 requires a review by someone other than the implementer before location sharing is enabled for real users. leisefuxX reviewed the built code at `e5959e3` (2026-12-19) and approved the design below for 40C3. He then reviewed the end-to-end encryption built since, at `24eb85f` (2026-12-20): positions, location keys, profiles, revocation and the safety code. He found no hole in the cryptography, and approved running 40C3 with this code once his fixes were merged (`6d43be7`, live since 2026-12-20). Fixes made after a review are marked "not reviewed again" (see "Review log"). Both reviews were done with an AI assistant, whose results the reviewer checked; neither is an audit. The app lock is designed and not built for 40C3. The project must not be described as audited or fully secure.

## How to review

- **Built, and reviewed at `e5959e3`:** identity creation, sign-in, invitations with commitments, safety numbers, strict Ed25519 checks. Code: `packages/crypto` (client), `packages/identity` (flows), `apps/server/src/auth.rs` and `friends.rs` (server); vectors in `packages/crypto/test-vectors/v1.json`, checked on both sides.
- **Built since, and reviewed at `24eb85f`:**
  - the non-extractable signing key (`4609edc`): `packages/identity/src/manager.ts`;
  - HPKE, location keys and location envelopes: `packages/crypto/src/hpke.ts`, `location-key.ts` and `location.ts`;
  - what the device does with them: `packages/identity/src/location-keys.ts` (own and friends' keys), `replay.ts` (the replay rule), `location-sharing.ts` (who gets what, the recipient's checks in order) and `location-feed.ts` (the session with the server);
  - the app's side: `apps/web/app/composables/useLocationFeed.ts`, and `packages/positioning/src/wire.ts` for the units of the payload;
  - the server: `apps/server/src/location_keys.rs` (certificates), and the relay's envelope checks in `hub.rs`;
  - vectors `hpke`, `locationKey`, `location` and `locationNegative` in `v1.json`, checked by `packages/crypto/src/e2ee.test.ts` and by `apps/server/tests/vectors.rs`, which opens the envelope with another HPKE implementation (the `hpke` crate);
  - profiles: `packages/crypto/src/profile.ts` (payload, header, sealing, the validation of names), `packages/identity/src/profile-sharing.ts` (the version rule, who gets a profile, the recipient's checks in order), `apps/server/src/profiles.rs` and `set_profiles` in `hub.rs`; in the app `useProfile.ts` and `ProfileSection.vue`; vectors `profile` and `profileNegative`, checked by `profile.test.ts` and by `vectors.rs` with the `hpke` crate;
  - revocation: `packages/crypto/src/revocation.ts` (the certificate), `packages/identity/src/revocation.ts` (how a friend's device checks a notice, the permanent mark), the refusal of a revoked friend's invitation in `friendship.ts`, `revoke` in `apps/server/src/auth.rs`, `revocations.rs`, and `revoke_identity` and `Tombstone` in `hub.rs`; in the app `RevocationCode.vue` and `RevokeDialog.vue`; vectors `revocation` and `revocationNegative`, checked by `revocation.test.ts` and by `vectors.rs`;
  - the safety code: `packages/crypto/src/safety-code.ts`, `scanSafetyCode` in `apps/web/app/composables/useFriendships.ts`, and in the app `ConnectedFriends.vue` and `QrScanner.vue`; vector `safetyCode`, checked by `safety-code.test.ts`.
- **Not for 40C3** (marked so): client state and device linking. One device per identity (decided 2026-12-19, following the independent review); the design stays for later. The app lock (decided 2026-12-19): it is designed, not built, and should be reviewed before it is written.
- The questions a review should answer are in "Review checklist" at the end. Remaining open questions are in "Open questions".

## Threat model

Protect:

- **Positions:** only friends the sender authorized can read them, with the precision the sender chose. The server never sees coordinates.
- **Profiles** (display name, avatar): only friends verified in person can read them.
- **Friend keys:** a malicious server must not be able to substitute a friend's key without the users noticing.
- **The sender's choices:** who receives positions, and how precisely, is decided on the sender's device, never by the server.

Attackers:

- **Network:** TLS (mandatory). End-to-end encryption does not replace it.
- **Server, honest but curious or breached:** reads everything it stores and relays, including a database dump. It must learn no positions or profiles, and must not forge, alter or replay messages undetected.
- **Server, actively malicious:** can also substitute keys at first contact, drop, delay, withhold or fork messages, and lie about friendships and settings. Pinning, in-person verification and device-held settings limit it; dropping and delaying cannot be prevented.
- **Whoever controls the code the browser runs** can read the keys. End-to-end encryption does not protect against this (see "Code delivery").
- **Other users and malicious friends:** cannot read others' messages, impersonate a friend, or reach someone without an invitation. A friend can send false positions about themselves.
- **Stolen or seized phone:** see "Key changes and revocation".

Out of scope: malware on the device, traffic analysis beyond "Metadata" below, and a friend who passes on what they legitimately received.

## Primitives

No custom algorithms. Everything comes from Web Crypto and one small Web-Crypto-only HPKE library.

| Purpose               | Primitive                                                                                                           | Implementation                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Identity signatures   | Ed25519 (RFC 8032), strict verification                                                                             | Web Crypto plus own checks; server `ed25519-dalek` `verify_strict`    |
| Public-key encryption | HPKE (RFC 9180), Base mode, DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-128-GCM (`0x0020` / `0x0001` / `0x0001`) | `@hpke/core` 1.10.1 with `@hpke/common` 1.13.0 (hpke-js), both pinned |
| Hashes, fingerprints  | SHA-256, SHA-512                                                                                                    | Web Crypto                                                            |
| Randomness            | CSPRNG                                                                                                              | `crypto.getRandomValues`, `crypto.randomUUID`; server: `rand`         |

The app refuses to run identity features in a browser without Web Crypto Ed25519 and X25519; there is no fallback to weaker primitives.

### The HPKE library

`packages/crypto/src/hpke.ts` is the only place that calls it. The code of the pinned versions was read on 2026-12-19 for three questions (the former open question Q2):

- **Only Web Crypto runs.** `DhkemX25519HkdfSha256` in `@hpke/core` uses `XCurveNativeDhkemPrimitives`: key generation, import and the agreement are `crypto.subtle` calls, HKDF and AES-GCM too. An error from Web Crypto is passed on as an error; nothing catches it to try another way. `@hpke/common` also ships an X25519 in JavaScript for other packages of the project. Nothing on the path used here imports it, and the release check fails if the web build contains it (docs/HARDENING.md, "Release checks").
- **A private key that cannot be exported opens.** Given the key pair, the library exports only the public key. Given the private key alone it first tries to export it as a JWK, so `hpke.ts` always passes the pair. Location keys are extractable when they are made, because they are stored as a JWK ("Storage on the device"); once loaded they are not.
- **An all-zero agreement is refused, but not by the library.** RFC 9180 §7.1.4 requires the check; the library leaves it to `deriveBits`, which Web Crypto specifies to fail on an all-zero result, and which does fail in every engine measured (docs/HARDENING.md, "X25519 across engines"). `hpke.ts` does not rest on that: a public key is used to encrypt only after an agreement with a fresh key gave a non-zero result (every low-order point gives zero with every key), and before opening, the agreement between the own key and the encapsulated key must be non-zero. The seven low-order points are negative test vectors (`locationNegative.lowOrderKeys`).

RFC 9180's test vector A.1.1 is reproduced by the tests (`hpke` in the test vectors). `@hpke/core` takes `@hpke/common` by version range, so `pnpm-workspace.yaml` overrides it to the version that was read, and a test fails when either installed version differs. An upgrade means reading the diff again.

### Signature verification

Chrome and Safari accept signatures under small-order keys, which "verify" any message. The client therefore checks before Web Crypto (`packages/crypto/src/ed25519.ts`): key and `R` canonical (`y < p`), on the curve and not one of the eight small-order points, and `S < L`. The curve check is the client's own: Web Crypto imports keys that are not on the curve. Clients then accept exactly what the server accepts. No friend whose signing key fails this is ever pinned; the server refuses such keys at registration. Negative vectors: `ed25519Negative` in the test vectors; measurements per engine in HARDENING.md.

### Encoding rules

- Bytes are base64url without padding in JSON, URLs and QR codes.
- Every signed or hashed structure starts with a **context string** `event-map/<purpose>/v1` and a zero byte, so a signature or hash for one purpose is never valid for another.
- Variable-length fields are length-prefixed (32-bit big-endian). Fixed-length fields are written as they are: UUIDs as 16 bytes, keys as 32 bytes, integers as 64-bit big-endian. Integers that are 32-bit on the wire (`protocolVersion`, `sequence`) are widened to 64-bit in signed structures.
- Signatures cover these canonical bytes, never JSON text.
- A short decimal code from a hash is its first 4 bytes as a big-endian integer, mod 10^n, zero-padded.

## Identity and keys

### Creation (on the device)

1. `identityId`: a random UUIDv4 (122 random bits).
2. A signing key pair (Ed25519) and an encryption key pair (X25519).
3. The user acknowledges that there is no recovery (SPEC.md §9).
4. Registration with proof of possession (see "Authentication").
5. The app offers the revocation certificate for saving (see "Revoking an identity"). It can be made again at any time.

Identity keys never rotate in protocol version 1: a new key means a new identity. Positions are encrypted to short-lived location keys signed by the identity key, not to the identity's X25519 key.

### Public identity bundle and fingerprint

```
identityBundle = "event-map/identity/v1" 0x00 || identityId (16) || signingKey (32) || encryptionKey (32)
fingerprint    = SHA-256(identityBundle)
```

Pinning the fingerprint pins the ID and both public keys. It is shown in the friend details and feeds the safety number. Invitations carry per-invitation commitments instead (see "Friend connections").

### Storage on the device

- Private keys are in IndexedDB: the Ed25519 pair as Web Crypto `CryptoKey` objects, the X25519 pair and every location key as the private key's JWK, imported again on load. Safari on iOS reads X25519 `CryptoKey`s back from IndexedDB as `null` (iOS 18.7), which would lose the identity. Measured again on an iPhone on 2026-12-19 for location keys: no form of an X25519 `CryptoKey` comes back, the JWK does, and so does the Ed25519 pair (docs/HARDENING.md, "X25519 across engines"). Never in `localStorage`, logs or error reports, never sent to the server.
- Pinned friends, their verification state, the local names the user gave them, the user's sharing settings for each friend, the friend's profile and the mark of a revoked friend are in IndexedDB too. The global sharing switch and the retention are in `localStorage`: the server learns both anyway. The user's own display name and avatar are in `localStorage` as well.
- **The private signing key is not extractable (decided 2026-12-19, following the review).** Nothing copies it now that there is no device linking. A script that runs in the page (an injected script or a malicious build) can use it while it runs, but cannot export it to use later, offline and unnoticed. This is about scripts only: the browser keeps the key in its own files, which an image of the phone gives up. Identities created while the key was extractable are converted once when the app loads them: the same key is imported again as non-extractable, and the stored record is replaced only once the new one reads back and signs; otherwise the old one is written back. The browser may keep the old copy in its files until it reclaims the space. The identity's X25519 key stays extractable as a JWK (the iOS bug above); without client state it is used for nothing but its place in the bundle.
- **App lock (not for 40C3, not built).** With a passphrase, the extractable private keys (X25519) are wrapped with a key derived from it (PBKDF2-SHA-256, at least 600,000 iterations; `wrapKey` with AES-KW and the keys as PKCS #8), and the local names and settings are encrypted with it. The signing key cannot be wrapped, because `wrapKey` exports it: an imaged phone gives it up even while the app is locked, and with it the thief can sign in as the user and certify a location key of their own, which lets them read friends' positions from then on until the identity is revoked. AES-KW takes only multiples of 8 bytes: an Ed25519 or X25519 key as PKCS #8 is 48 bytes, a JWK is whatever its JSON comes to. It must be a passphrase and not a PIN, because the iterations do not protect six digits on an imaged phone (a GPU tries all of them in minutes); the app refuses short and digits-only input, with a minimum that is not decided yet. While the app is locked, an imaged phone then gives up the signing key, but not the names, the settings or the location keys of past periods.

## Authentication

Challenge-response with the identity signing key.

- `POST /auth/challenge` returns `{ challengeId, nonce, expiresInMs }`. The nonce is 32 random bytes; a challenge lasts 60 seconds and is consumed by the first attempt to use it, successful or not.

### Registration (first time)

`POST /auth/register` with `{ identityId, signingKey, encryptionKey, challengeId, signature }`:

```
signature = Ed25519-Sign(signingKey,
  "event-map/register/v1" 0x00 || len(origin) || origin || nonce (32) || identityBundle)
```

The server verifies the signature with the submitted key (proof of possession), consumes the challenge, rejects a known `identityId`, stores the public keys and opens a session.

A deleted identity leaves a tombstone, `SHA-256("event-map/tombstone-id/v1" 0x00 || identityId)` → `SHA-256("event-map/tombstone-key/v2" 0x00 || identityId || signingKey || encryptionKey)`, and its ID can be registered again only with both keys unchanged, so nobody else can take over a known ID. A database dump does not list deleted IDs; it can only confirm one already known. Tombstones written before the hash covered both keys (`"event-map/tombstone-key/v1" 0x00 || identityId || signingKey`) still count, for the signing key alone. A revoked identity never comes back (see "Revoking an identity").

### Sign-in

`POST /auth/login` with `{ identityId, challengeId, signature }`:

```
signature = Ed25519-Sign(signingKey,
  "event-map/login/v1" 0x00 || len(origin) || origin || nonce (32) || identityId (16))
```

The origin binds the signature to this site: a signature obtained by another site is useless here. The server takes it from the request's `Origin`, which must be on its list of allowed origins; the same list guards CSRF and the WebSocket. Production therefore allows exactly one origin (`ALLOWED_ORIGINS`): every further entry, such as a staging or development origin, is another site the server trusts.

### Sessions

- The session token is 32 random bytes in the cookie `__Host-session` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`). The server stores only its SHA-256.
- Sessions expire after 24 hours, or 2 hours without use; the client signs in again by itself. Sign-out and deletion end them.
- **Revocation closes live connections:** a WebSocket belongs to the session it was opened with and is closed within a second when that session ends.
- **CSRF:** state-changing requests need an allowed `Origin` and the header `X-Event-Map: 1`, which a cross-site form cannot send. The WebSocket handshake checks the `Origin` and the cookie.

## Friend connections

### Invitation tokens

- 32 random bytes, valid for 5 minutes, single use. **The client generates the token** and sends only `SHA-256(token)`; the server sees the token first when someone redeems it.
- Tokens and commitments travel in the URL **fragment** (`#…`), which browsers do not send to servers. The app takes the fragment out of the address bar and the history as soon as it has read it, so a token does not linger there.
- A new invitation invalidates the inviter's unredeemed ones.

### Commitments instead of fingerprints

The fingerprint never changes, so putting it in invitations would let anyone who sees two of them link them (SPEC.md §10 forbids a permanent identifier there). QR codes and links carry a commitment bound to the one invitation:

```
invitationCommitment = SHA-256("event-map/invitation/v1" 0x00 || token (32) || identityBundle)
responseCommitment   = SHA-256("event-map/invitation-response/v1" 0x00 || invitationId (16) || identityBundle)
```

The other side recomputes it from the bundle the server returns. A substituted bundle fails the check as a substituted fingerprint would (second-preimage resistance). Whoever already knows a bundle (a friend, the server) can test whether a link belongs to it; whoever only sees links cannot connect them.

### QR invitation (verified in both directions)

1. A creates an invitation and shows `https://<origin>/#i=<token>.<invitationCommitmentA>` as a QR code.
2. B scans it **in the app** and redeems the token. The server returns A's bundle; B checks it against `invitationCommitmentA` and aborts on a mismatch.
3. B accepts: B pins A and confirms. Only now does the server show B's bundle to A, so opening a code or link reveals nothing to the inviter. An opened link is redeemed only after the user taps Continue, since anyone can make a phone open a link.
4. B shows `https://<origin>/#r=<invitationId>.<responseCommitmentB>`.
5. A scans it, fetches B's bundle, checks it against `responseCommitmentB`, pins B and confirms. The friendship is active and **verified**.

Each side pinned the other's key from the other's screen, so the server could not substitute either. The server's "key-verified" flag only gates relaying; the protection is on the clients, which never encrypt to or accept from a key that is not pinned and verified. This holds only if the code came from the friend's own screen, not a forwarded screenshot; the scanner says "scan only from your friend's own phone, in person".

### Link or short code (unverified until checked)

- **Link:** `#i=<token>.<invitationCommitmentA>.<code>`, sent through a messenger. The commitment came through the same, possibly untrusted channel, so the result is unverified.
- **Short code:** 8 base32 characters (40 bits) naming the invitation for 5 minutes. A global redemption ceiling (5 per second with bursts of 50, about 1,550 in 5 minutes, real users included) keeps guessing a live code at about 10⁻⁹ per code and lifetime; with k live codes, the chance of hitting one of them is k times that. The ceiling is one for everybody: about 60 throwaway identities on 10 addresses can use it up with junk codes and keep everyone from redeeming short codes, while QR codes and links go on working. Longer codes would ease both (see "Open questions"). Whoever redeems a code learns the inviter's ID and public keys.

An unverified friendship exchanges no positions and no profiles. The users check each other's keys in person: each scans the **safety code** on the other's phone, or they compare a **safety number**.

**Safety code** (built 2026-12-19, following the independent review: people compare a scanned code completely, a number they read often only in part). Each client shows the friend a QR code with a hash of both fingerprints, its own first:

```
safetyCode = "event-map-safety-v1:" || base64url(SHA-256("event-map/safety-code/v1" 0x00
                                                 || ownFingerprint (32) || pinnedFingerprintOfFriend (32)))
```

The friend's client scans it and compares all 32 bytes with the hash of the fingerprint it pinned for the friend, then its own. If they are equal, the friend's device is the identity pinned here, and it pinned this device's identity: neither side has a substituted key. The scanning client marks the friend verified, as it does when the user confirms the number. The other client learns nothing from being scanned, so each scans the other.

- A server that substituted keys on both sides needs two different pairs of fingerprints with the same SHA-256 hash, a collision of about 2¹²⁸ tries, where the safety number takes about 2¹⁰⁰ for all 12 groups and far less for the groups people do compare.
- The code holds nothing secret: whoever knows both public identities can make it, the server included. What it proves comes from where it was scanned, the screen of the friend's own phone. So it is plain text and no link, and the app takes it only from its own scanner, opened in the friend's entry: nothing that arrives in a message or opens the app can stand in for a scan.
- The order makes the code differ on the two devices. A client knows its own code, for example from a screenshot, and says so.
- A code that does not match verifies nothing. The app cannot tell why: it is from someone else, made for someone else, or one of the two devices holds other keys. It says to check that the friend opened this user's entry, and not to trust the connection if they did.
- It names neither identity, as SPEC.md §10 asks of QR codes: whoever sees it learns nothing without both public identities, and two codes of one person for two friends have nothing in common.

**Safety number,** for when no camera works:

```
safetyNumber = SHA-512("event-map/safety-number/v1" 0x00 || min(fpA, fpB) || max(fpA, fpB))
```

The first 60 bytes give 12 chunks of 5 bytes, each shown as a 5-digit number (the chunk as a 40-bit integer mod 100000). A server that substitutes keys on both sides can search for a pair of fake identities whose numbers agree in the first groups, and people tend to compare only those. It is a collision search over both sides and costs only hashes, since the ID in a fake bundle is free to choose: about 2¹⁷ tries per side for the first 2 groups, about 2³³ for the first 4, about 2¹⁰⁰ for all 12. Only the whole number protects; so the app offers the safety code first, shows the number only on request, and asks to compare all 12 groups.

### Re-adding a friend

An invitation that leads to an already pinned identity keeps the pin and its verification if the keys are the same, and is refused with a key-change warning if they differ: the user must remove the old friend and verify the new keys in person. An identity the client has seen revoked is refused for good (see "Revoking an identity").

## Messages

### Sharing settings live on the sender's device

The global switch, per-friend sharing, precision, "only while active" and retention are stored and decided on the sender's device. The server gets a copy to enforce as well, but a value from the server never widens sharing or raises precision; a differing server copy is overwritten with a warning. Until the device's value is loaded, sharing is off.

### Location keys

Positions are encrypted to short-lived X25519 **location keys**, so that a stolen private key reveals only a limited period:

```
locationKeyCert = "event-map/location-key/v1" 0x00 || identityId (16) || keyId (16)
                  || notAfter (8) || locationKey (32)
signature       = Ed25519-Sign(identitySigningKey, locationKeyCert)
```

- A device creates a new location key every 12 hours (`notAfter` = creation + 13 h) and uploads the certificate. The private key never leaves the device: there are no linked devices and no client state to carry it.
- Senders check the certificate with the pinned signing key and that `notAfter` is in the future, but no more than 13 hours and 5 minutes ahead (the lifetime plus clock differences), so that no certificate keeps a key in use for longer than planned. The server can withhold a certificate but not forge one. A location key that gives an all-zero X25519 agreement is refused, as an identity's encryption key is.
- The recipient deletes a private location key once `notAfter` plus the longest retention (7 days) has passed.

As built:

- **On the device** the private location key is stored as a JWK in IndexedDB, like the identity's X25519 key and for the same reason ("Storage on the device"), and imported as non-extractable for use. The key is stored before its certificate is uploaded. A device whose clock was set back behind the creation of its newest key makes a new one: friends would refuse the old certificate as valid for too long.
- **The server** takes a certificate with `PUT /location-keys`. It checks the signature with the identity's signing key, that `notAfter` is in the future and at most 13 h 5 min ahead, and that the key is not one of the low-order points. It keeps the unexpired certificates of an identity, at most 4 (a new one replaces the one that ends first), in PostgreSQL, and deletes them when they run out and with the identity. An identity may upload 4 new ones at once, then one an hour; the certificate it already has costs nothing, so the app uploads its current one after every sign-in and every reconnect.
- **Friends get them** in the friend list (`GET /friends`) and, while connected, in a `locationKey` message when a new one is uploaded: only friends verified on both sides, whatever the sharing settings, so that the list of who gets a key does not tell a friend how they are set. The sender uses the valid certificate that ends last. A certificate counts for the signing key that was pinned when it was checked: after a key change nothing is encrypted to what the old key vouched for.
- A friend without a valid certificate gets no envelope. A last known position reaches a friend only if it was encrypted while one of the friend's keys was valid, and can be opened for as long as the friend keeps that private key.
- **What a certificate tells:** `notAfter` is the creation time plus 13 hours, so the server and verified friends learn roughly when the app was open to make a key, twice a day.

### Location envelope

One envelope per authorized recipient and update (no group keys, no shared ciphertext). "Authorized" and the precision come from the sender's device.

1. **Payload**, 49 bytes, a fixed length so that the ciphertext length is the same for every position. Precision is applied before encryption (see "Precision").
   ```
   payload = version (1) || floorIndex (2) || x (4, mm, signed) || y (4, mm, signed)
             || accuracyCentimetres (4) || source (1: 0 manual, 1 steps, 2 real) || flags (1)
             || timestamp (8) || sequence (8) || sessionId (16)
   ```
   `floorIndex` counts the levels of the venue model in its order. In `flags`, bit 0 says that the position was reduced to a room, area or grid cell, and bit 1 that the sender set it more than 30 minutes ago and may have moved since (`timestamp` is the time of sending, so it cannot tell); the other bits are zero.
2. **Header**, 182 bytes: its fields travel in the clear for the server's checks; the recipient rebuilds the bytes from them and the pinned fingerprints.
   ```
   header = "event-map/location/v1" 0x00 || protocolVersion (8) || senderId (16) || recipientId (16)
            || sessionId (16) || sequence (8) || timestamp (8) || retainUntil (8, 0 = none)
            || keyId (16) || senderFingerprint (32) || recipientFingerprint (32)
   ```
3. **Signature, inside the sealed part:** `signature = Ed25519-Sign(senderSigningKey, header || payload)`. The header starts with the context string, so this signature is valid for nothing else.
4. **Encryption:** HPKE Base mode to location key `keyId`, `info = "event-map/location/v1"`, `aad = header`, a fresh ephemeral key per envelope, `plaintext = payload || signature` (113 bytes). `ciphertext = enc (32) || sealed plaintext (129)`: 161 bytes for every envelope.

**The signature travels only inside the ciphertext** (decided 2026-12-19, following the independent review). Outside it, the server, a database dump or whoever orders the data handed over would hold proof, which anyone can check, that the sender sent this recipient an envelope at this time. Inside, only the recipient can show it. The cost: 64 bytes more per envelope, and the recipient can check nothing but the fields in the clear before it decrypts. HPKE Base mode does not say who sealed: whoever knows the location key can make a ciphertext that opens, so nothing counts as received before the signature inside has verified.

For the server this changes the wire format, not its work. It knows the sender from the session and never verified an envelope signature. The `signature` field is gone, `keyId` is new, and the server refuses a `ciphertext` that does not have exactly the length of an envelope.

`sessionId` is a random UUIDv4 the client draws once per app session and keeps across reconnects. It is announced in the first WebSocket message (`hello`), not the URL; the server binds it to the connection, refuses envelopes with another, and never assigns one. While sharing, the client sends every 2 seconds whether or not the user moved, and only while the app is on screen: when it is hidden, the connection is closed.

The recipient, in this order:

1. rejects an unknown `protocolVersion`;
2. checks that `recipientId` is itself, that the sender is a pinned friend it verified, and that it holds `keyId`; it builds the header from the fields in the clear, its own fingerprint and the **pinned** sender fingerprint;
3. checks freshness and replay (below), without recording anything yet;
4. decrypts with `aad = header` and takes the plaintext apart; any other length than 113 bytes is rejected;
5. verifies the signature over `header || payload` with the pinned signing key;
6. checks that `timestamp`, `sequence` and `sessionId` in the payload equal the header, and validates the payload (below);
7. asks again whether the sender is a pinned friend it verified, with the same keys, whom it wants to see: steps 2 to 6 wait for storage and for decryption, and the user may have removed the friend, or a revocation may have come, meanwhile (review of 2026-12-20, C11). Only then it records the envelope for the replay rule and shows the position.

The sender likewise seals one update for all friends and then sends only the envelopes that this device's settings still allow: for a friend still listed, verified with the same keys and shared with, not more precise and not kept longer than the settings now say.

The AAD and the signature bind every header field, and the fingerprints bind the ciphertext to both identities: an envelope for one recipient is useless to another, even to a friend who decrypts it and seals it again.

### Precision

The sender reduces a position before it encrypts it, for each recipient; a precise position is never sent to be shown less precisely. `approximate` is a pure function of the position and the venue model (built: `createApproximator` in `packages/positioning`): the centre of the smallest room or area of at least 150 m² around it, otherwise the centre of a 25 m grid cell on the same floor. No noise is added, so updates from one place are identical and averaging them gives no more than one of them. `accuracyCentimetres` carries the size of that room or cell alone, never the sensor's, which changes from one update to the next. What a friend still sees is the moment the room or cell changes.

### Replay protection

- `sequence` starts at 1 per session and recipient and increases by one per update. One counter for all recipients would tell each friend how many others get the sender's position.
- **Live:** `now − timestamp ≤ 15 s` and `timestamp − now ≤ 5 s`.
- **Held last known position:** an older envelope is accepted only if `retainUntil ≥ now`, `retainUntil ≠ 0`, and it is newer than anything accepted from that sender. Live or held follows from the age, never from a flag the server sets.
- The recipient keeps per sender, **in IndexedDB**: the newest accepted `timestamp` and `(sessionId, highest sequence)` of recent sessions. A known session needs a higher sequence. An unseen `sessionId` is accepted at whatever sequence it arrives with, since the recipient may have been offline when the session began or may get a held envelope first, and may be up to 5 s older than the newest accepted timestamp (clock corrections); from then on its sequence must rise. Requiring `sequence` 1 would add nothing, because the freshness checks are what stops replays, and would lose a whole session to one missed envelope. The 8 most recent sessions per sender are kept.
- **Once more after a restart:** positions are not stored on the device, so an app that starts again has none to show. The newest accepted envelope of a sender (the same session and sequence) is therefore accepted one more time per start of the app, live or held by its age: this is how the server's held copy reaches an app that had already seen it. Not after the server reported that the sender stopped sharing, and not past `retainUntil`. It shows nothing the app had not accepted before.
- The state is written every 2 seconds and when the app is hidden or closed. An app that crashes can lose the last 2 seconds of it: envelopes of that time, still within the 15 s, could then be accepted a second time.
- The state of a friend is deleted when the user removes the friend on this device, and with the identity. A friend the server stops listing keeps their state: the server cannot make a device forget what it accepted.
- The server applies the same freshness checks before relaying, and a rising sequence per friend on each connection (built). Envelopes to an ID that is not a friend are dropped before that check, so that random recipients leave no state behind (review of 2026-12-20, S7); the sender knows its friends, so this tells it nothing. Its sequence check does not survive a reconnect or span two connections of one session: only the authenticated sender could replay that way, and the recipients' rule above is what protects them. It answers a repeated sequence to a friend the same way whether or not the envelope is delivered, so the answer does not tell the sender whether the friend lets them be seen.

### Validating received positions

A friend's position is a claim by their device. The recipient accepts a payload only if it has exactly the payload length and `version` 1, `floorIndex` is a floor of the venue model and `x`, `y` are within its bounds plus a margin (the outlines of the model plus 250 m), `accuracyCentimetres` is between 1 m and 1 km, and `source` and `flags` have known values. The sender applies the same bounds and sends nothing from outside them. The UI says that positions are reported by the friend's device.

### Profile

A display name and an avatar, both optional, for friends verified in person. A profile is built like a location envelope, to the friend's location key, with its own context and header:

```
profile       = version (1) = 1 || avatar (2) || nameLength (1) || name (160, UTF-8, zero padded)
profileHeader = "event-map/profile/v1" 0x00 || senderId (16) || recipientId (16) || profileVersion (8)
                || keyId (16) || senderFingerprint (32) || recipientFingerprint (32)
```

The signature is inside the sealed part here too: `signature = Ed25519-Sign(senderSigningKey, profileHeader || profile)`, HPKE Base mode with `info = "event-map/profile/v1"`, `aad = profileHeader` and `plaintext = profile || signature` (228 bytes). `ciphertext = enc (32) || sealed plaintext (244)`: 276 bytes for every profile, so the server cannot tell a long name from a short one, or a name from none.

- **Version:** `profileVersion` is a counter on the sender's device, raised by one with every change. There is no freshness check. The recipient keeps the profile with the highest `profileVersion` it has seen and ignores every other, so the server cannot bring back a name that was changed.
- **Taking a name back:** a profile with `nameLength = 0` says that the sender has no display name. It is sent like any other, so friends drop the old name.
- **Sending:** `PUT /profiles` with one profile per friend. The app sends only to friends verified in both directions, and the server takes a profile only for those. The server tells each sender which `profileVersion` it holds for which friend, and the app sends again where that is not its current one: after a change, for a new friend, and after the server lost it (for the same version at most every 10 minutes).
- **A lost counter:** the counter is kept with the profile on the device. If the device loses it and starts again at 1 while the server holds a higher version, the app continues one above that, so friends take the new profile. It believes the server only below 2^40, the highest version the server takes, so a server that names a huge version cannot use the counter up, and the version the app continues with is one the server takes (review of 2026-12-20, S11). If the server has lost the profile too, friends keep the old name until the counter passes the version they have, or until they remove the friend and connect again.
- **The server** keeps the latest profile per sender and recipient **in memory only**, like held positions, and never in the database: a restart loses them, and the senders' apps upload them again. It hands a profile to its recipient with the friend list and, while connected, as a `profile` message. It deletes it with the friendship and with either identity. It sees who has set a profile for whom and how often it changed, and nothing of its content.
- **The recipient** checks that the profile is for itself, from a pinned friend it verified, to a location key it holds, and newer than the one it has. Then it decrypts with `aad = profileHeader`, verifies the signature with the pinned signing key, and validates the content. Only then it stores the profile with the pinned friend.

The recipient validates a profile as it does a position, before it stores or shows it. A profile that fails is rejected, not cleaned:

- **Form:** version 1; `nameLength` at most 160; the padding all zero; the name valid UTF-8.
- **Display name:** at most 40 characters (Unicode code points), in NFC. No control characters, no line or paragraph separators, and none that change the text direction (U+061C, U+200E–U+200F, U+202A–U+202E, U+2066–U+2069). No space at either end, and at least one character that is visible: spaces, format and default-ignorable characters, combining marks, variation selectors and the blank Braille pattern (U+2800) do not count, so neither does a name of Hangul fillers (U+3164 and others). Or no name at all.
- **Look-alikes:** a display name equal to another friend's display name or local name, compared after NFKC, lower case and dropping invisible characters and spaces, is shown with a warning that two friends carry this name: in the friend list, on the friend's label on the map and in the friend's card. Letters of another script that merely look the same pass this check. The app isolates every name from the text around it (`<bdi>`, or U+2068…U+2069 in text built as a string), so a right-to-left name cannot reorder what stands next to it.
- **Avatar:** 0 for none, or the number of a preset symbol (1 to 16). Never image data, so nothing is decoded. An unknown number gives no avatar. The numbers and their symbols are listed in `packages/identity/src/profile-sharing.ts`.

The name a user gave a friend on their own device comes first. The friend's display name is shown where the user gave none, and in the friend's details. A profile that did not open is not shown and not stored; the name the device had stays.

### Client state (not for 40C3)

Not part of 40C3: with one device per identity there is nothing to sync. The design is kept for later; if it comes back, the private location keys stay out of it (see "Open questions").

Pinned fingerprints, verification states, local names, sharing settings and the current private location keys, synced between linked devices: encrypted to the identity's own X25519 key with context `event-map/client-state/v1`, and signed. Whether the location keys stay in it is open: encrypted to the long-term key and kept by the server, they are no longer forward secret (see "Open questions").

- Changes are per entry, each with the device that made it and its counter (a version vector in the signed header), so concurrent edits merge instead of overwriting.
- "Key changed", "removed" and "verification withdrawn" are sticky: a merge never undoes them, only a new verification in person. "Revoked" is permanent: nothing undoes it.
- A device rejects a state with an older vector than one it has seen; a new device gets the current vector in the linking bundle.
- The server can still delay, withhold or fork states; the Devices screen shows a short hash of the current state so devices can be compared.

## Linking a device (not for 40C3)

Not part of 40C3 (one device per identity). The design is kept for later.

The confirmation code is a short authentication string. It is safe only if a server in the middle must fix its own values towards a device before it learns that device's random value; otherwise it tries about a million values until the codes match. The devices keep this order themselves. A server that holds a value back protects nothing, because the server is the attacker here.

1. The new device makes an ephemeral X25519 pair `N` and a random 32-byte `rN`. It posts `N.public` and keeps `rN` to itself. It shows the pairing ID, `N.public` and `rN` as a QR code, and a pairing code for the path without a camera. Identity keys never appear in a QR code or URL.
2. The existing device scans the QR code and uses `N.public` and `rN` from it, never the server's copies. Without a camera the user types the pairing code, and the server hands over `N.public`.
3. The existing device makes `E` and `rE` and posts only `commitE = SHA-256("event-map/link-commit/v1" 0x00 || E.public || rE)`, which the server passes to the new device.
4. The new device posts `rN` only once it holds `commitE`. The path without a camera rests on this.
5. The existing device opens `E.public` and `rE` only once it holds `rN`. The new device checks them against `commitE` and ends the pairing if they do not fit.
6. Both compute `code = SHA-256("event-map/link-code/v1" 0x00 || N.public || E.public || rN || rE)` as 6 digits. **The user types the code shown on the new device into the existing device.** One attempt: a wrong code ends the pairing on both sides.
7. The existing device warns that the new device gets full control of the identity, then encrypts the bundle (private keys as PKCS #8, the client state and its version vector) with **HPKE Auth mode** (sender `E`, recipient `N`, `info = "event-map/link/v1"`).
8. The new device stores the keys and signs in. The pairing is deleted on use or after 2 minutes.

Without a camera the server sees every value, so only the order protects. Towards the new device it must commit before it learns `rN`; towards the existing device it must name an `rN` before it learns `E.public` and `rE`. Whichever side it finishes first, the code on the other side is then out of its hands and fits with a chance of one in a million. With a camera it cannot replace `N.public` or `rN` at all.

Every device lists the identity's linked devices and when each was linked, so a device added by phishing becomes visible. A linked device cannot be revoked on its own (same keys): the remedy is to revoke the identity.

## Key changes and revocation

- **Unexpected key change:** a bundle for a pinned friend with another fingerprint is treated as an attack: the client stops sending to and accepting from that friend, warns, and requires verification in person again. Identities never rotate keys, so a legitimate change means a new identity.
- **Removing a friend or revoking sharing:** the server deletes the friendship, permissions, held envelopes and profile at once and stops relaying. Clients delete cached positions and, on removal, the pinned key. Positions already received cannot be recalled.

### Revoking an identity

The app makes a revocation certificate, which the user saves away from the phone:

```
revocation  = Ed25519-Sign(identitySigningKey, "event-map/revoke/v1" 0x00 || identityBundle)
certificate = "event-map-revoke-v1:" || base64url(identityId (16) || signingKey (32) || encryptionKey (32) || revocation (64))
```

The app offers it right after the identity is created (save as a file, or copy) and shows it again under "Your identity". It is not stored: the signing key makes it again each time, which works although the key cannot be exported. The signed bytes name no origin and no challenge, so the certificate works whenever it is needed, on whatever server has the identity. Sending it twice only revokes again.

`POST /auth/revoke` with the bundle and the signature deletes the identity on the server, closes its sessions and ends its friendships, as a deletion by its owner does. It needs no session: the app offers it to anyone (Friends → "Lost a phone? Revoke its identity"), who pastes the certificate. It reveals only the public bundle; a careless copy only risks someone revoking the identity. The server answers `204` when the identity is revoked (also when it was before, with these keys), `401` when the signature does not verify, and `404` when it has no identity with this ID and these keys: one answer for an unknown ID and for other keys, so it confirms nothing about an ID.

Unlike a deletion, a revocation is final. Whoever has the phone has the keys, and could otherwise register the identity again and ask friends to re-add it:

- **Server:** it keeps a revocation tombstone apart from the deletion tombstone: the signature, stored under `SHA-256("event-map/revoked-id/v1" 0x00 || identityId)`. An ID that has one is never registered again, with any key (`410`). Should one be stored as a live identity all the same (registered again by a relay from before revocations, then upgraded), the server deletes it when it loads, and when the revocation is sent again (review of 2026-12-20, S9). The request carries the whole bundle, so it also works on an identity that was deleted before: the server then checks the bundle against the deletion tombstone. The tombstone stays until all data is deleted after the event.
- **Notice:** the server goes on answering for a revoked ID with the signature, so a friend who was offline gets it later: `POST /revocations` with up to 64 IDs, by a signed-in client, answers with the signatures of those that were revoked. A client asks for every pinned friend the server no longer lists, each time it loads the friend list and for one friend at most once an hour. It loads the friend list when the server says that a friend's sharing stopped, which the server does when a friendship ends. It rebuilds the signed bytes from the bundle it pinned and verifies them with the pinned key. The signature alone names nobody, so a database dump still only confirms an ID and keys that are already known. The answers do tell a signed-in client about an ID it already knows: `POST /revocations` whether it was revoked, and a registration with it (`410`, `409` or success) whether it was revoked, exists or is free. Only `POST /auth/revoke` confirms nothing about an ID. `POST /revocations` has no rate limit of its own; it needs a session and takes at most 64 IDs (review of 2026-12-20, S11).
- **Clients:** on a valid notice the client marks the pinned friend **revoked** and deletes the friend's profile; the cached position went when the server stopped listing the friend. From a pin with the mark nothing is accepted and nothing is sent to it, whatever the server lists. The mark is permanent. When the user removes a revoked friend from the list, the device keeps the ID, the keys and the mark, without the name. An invitation that leads to an identity with the mark is refused, with any keys; the re-adding rule does not apply to it. The marks go only when the user deletes their own identity from the device.
- **The revoked device:** it can no longer sign in, and registering again is answered with `410`. The app says that the identity was revoked and offers to delete it from the device.
- **Limits:** a malicious server can withhold the notice. Then only telling the friends helps, who remove the friend by hand. A friend who removed the pin before the notice came has no mark; an honest server still refuses the ID. Whoever holds the unlocked phone can show the certificate and revoke the identity, which is no more than the deletion they could do anyway.

### Stolen or seized device

The unlocked phone, or an image of it, gives up the private keys, all pinned friends with their local names (often real names, which turns the pseudonymous friend graph into a named one) and the current position. The thief can read friends' positions and impersonate the user until the identity is revoked or each friend removes it. A revoked identity cannot be registered again, and friends' clients refuse it for good. Location keys limit what recorded envelopes from earlier periods reveal. There is no app lock at 40C3 (see "Open questions"): the phone's own lock is what protects the keys and names.

## Code delivery

Whoever serves the app (HTML, JavaScript, service worker) can ship code that reads the keys: a breached operator, build, host or dependency could do it once and revert. End-to-end encryption protects against a breached database, a recorded relay and a curious operator, not against whoever controls the code. Mitigations: the static app on its own origin and other infrastructure than the relay, reproducible builds with published hashes, a strict CSP with Trusted Types, pinned dependencies, and release checks that keep development code out (details in HARDENING.md).

## Protocol versioning

`protocolVersion = 1` in every envelope and `v1` in every context string. Any other version is rejected: no negotiation, no fallback to an older or unencrypted format. A future version gets new context strings.

## Threats and remaining risks

| Threat                                      | Mitigation                                                 | Remaining risk                                        |
| ------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- |
| Network attacker                            | TLS, HSTS                                                  | none beyond TLS                                       |
| Breached database or recorded relay traffic | End-to-end encryption, location keys, no history           | metadata (below)                                      |
| Malicious relay substituting keys           | Commitments, QR flow, safety numbers, pinning              | trust on first use until verified                     |
| Malicious relay changing sharing settings   | Settings decided on the sender's device                    | it can still withhold                                 |
| Malicious or breached code delivery         | Separate hosting, reproducible builds, CSP, location keys  | keys usable, the X25519 key exportable, by such code  |
| Injected script (XSS)                       | CSP with Trusted Types, no `v-html` or `eval`, own origin  | key use while it runs; export of the X25519 key       |
| Stolen or seized phone                      | Revocation certificate, location keys (no app lock)        | full access until revoked                             |
| Malicious friend                            | Positions validated and labelled as claims                 | false positions about themselves                      |
| Guessing short codes                        | 40-bit codes, global redemption ceiling, 5-minute lifetime | about 10⁻⁹ per code; an unverified friendship at most |
| Using up the short-code ceiling             | Limits per address and per identity                        | short codes blocked for all; QR codes and links work  |

Further limitations:

- **Forward secrecy only per location-key period** (up to 13 hours plus retention). **No post-compromise security:** a stolen identity key works until the identity is revoked.
- **Signatures are not deniable towards friends (decided).** A friend can prove that the sender sent a position: the signature covers the header and the payload, and the friend holds both. Without signatures, whoever stole a recipient's key could show them fake positions from any friend. The server can prove nothing about a position: the signature is inside the ciphertext, so the server, a database dump or whoever orders the data handed over has only the relay's own records of who sent to whom and when. Two signatures of the identity do reach the server: a revocation, which is meant to be proof, and each location-key certificate, a signature over its `notAfter` that shows roughly when the app was open, kept until it runs out (docs/PRIVACY.md).
- **Metadata:** the server sees who is friends with whom, who sends to whom and when (constant cadence hides movement, not sharing itself), the number of recipients, presence, IP addresses, retention choices and the number of devices. A database dump reveals the friend graph by ID, settings, public keys and the day of last sign-in, but no names.
- **Withholding and forking:** the server can drop or delay messages and hide that a friend is online. Clients show the age of positions honestly but cannot force delivery.
- **Storage eviction** loses the identity: there is no linked device to restore it from. The user creates a new one and adds their friends again.

## Open questions

- **Location keys and linked devices (review of 2026-12-18), decided for 40C3:** one device per identity, without linking and without client state (2026-12-19, following the independent review), so location keys stay forward secret. For a later event with linking: as specified, the client state would carry the private location keys, encrypted to the identity's long-term X25519 key and kept by the server, and whoever recorded the states and later got the identity key would read every period. Options then: location keys per device, signed by the identity key and never synced (one envelope per device of a recipient); or a seed handed over in the linking bundle, from which each period's key follows by one-way hashing, old seeds deleted.
- **App lock with a non-extractable signing key:** the lock cannot wrap the signing key, so it no longer protects the identity on an imaged phone, only the names, settings and past location keys. Decided 2026-12-19: not for 40C3. The revocation certificate is the remedy for a lost phone. Whether a lock is worth building later is open.
- **Hardening the safety number (review of 2026-12-18):** the review proposed the layout of Signal, one half per identity. That does not raise the cost: with n compared bits the search is about 2^(n/2) per side either way, and when only the first groups are compared, a split number leaves one of the two keys unchecked. What Signal's number adds is 5,200 hash rounds per try, about 2¹² times the work: enough to make 4 groups costly, not 2. It would change the built safety number and its vectors. It matters less since the safety code is what the app offers first (see "Link or short code").
- **Not decided:** a QR code that changes every 30 seconds with a response window (makes forwarding screenshots impractical); 10-character short codes (would allow a 1000× higher redemption ceiling for the same guessing bound, too high to use up).

## Review checklist

A review should cover at least:

1. The HPKE suite and modes, and the `info` and AAD bindings. In code since 2026-12-19: `hpke.ts`, `location.ts`, `profile.ts`.
2. The encodings and context strings: no ambiguity, no cross-purpose signatures or hashes.
3. Sign-in, challenge lifetime, sessions and CSRF.
4. The invitation flows: neither the QR flow nor the safety number can be bypassed by a malicious server, and the commitments bind the bundle as strongly as the fingerprint. The safety code is in code since 2026-12-19: `safety-code.ts`, and `scanSafetyCode` in `useFriendships.ts` for where a code is taken from.
5. Replay and ordering on client and server. The client's rule is in code since 2026-12-19: `replay.ts`, with the order of the recipient's checks in `location-sharing.ts`. For profiles the rule is the version counter: `openFriendProfile` and `caughtUp` in `profile-sharing.ts`, `set_profiles` in `hub.rs`.
6. Extractable identity keys copied by device linking, and the commit-before-reveal linking flow (not for 40C3).
7. Location keys (in code since 2026-12-19: `location-key.ts`, `location-keys.ts`, `location_keys.rs`), and the client-state merge (not for 40C3).
8. Signatures versus deniability: the signature inside the sealed part, and what a friend and the server can prove. In code since 2026-12-19: `sealLocation` and `openLocation` in `location.ts`, `sealProfile` and `openProfile` in `profile.ts`. The server keeps two signatures of the identity: a revocation, which is meant to be proof, and the location-key certificates, which tell roughly when the app was open.
9. That the built code matches this document (test vectors, negative tests). For the code since `e5959e3`: the vectors `hpke`, `locationKey`, `location`, `locationNegative`, `profile`, `profileNegative`, `revocation`, `revocationNegative` and `safetyCode`.
10. Revocation: that only the identity's key revokes it, that a notice cannot be forged or turned against another friend, that a revoked ID cannot come back, and what the answers of `POST /auth/revoke` and `POST /revocations` give away. In code since 2026-12-19: `revocation.ts` in `packages/crypto` and `packages/identity`, `revoke` in `auth.rs`, `revoke_identity` in `hub.rs`.

## Review log

### Automated reviews

They do not count as the independent review.

- **2026-12-15:** worked in; the findings are in this file's git history.
- **2026-12-18** (issue #1): worked in: the order of device linking, final revocation, the replay rule for a new session, how precision is reduced, and smaller points (short codes, app lock, profile validation, certificate lifetime, allowed origins). Open: location keys with linked devices and the hardening of the safety number (see "Open questions"). The place of the envelope signature was decided on 2026-12-19: inside the sealed part.

### Independent review

**leisefuxX, 2026-12-19, commit `e5959e3`** (issue #2). Done with an AI assistant; the reviewer checked its results and counts it as his review. Scope: the built parts (identity, sign-in, invitations, pinning, relay), checklist items 2, 3, 4, 5 and 9. Items 1, 6, 7 and 8 are not built; for them the review gives design opinions. The same day the reviewer approved running 40C3 with the end-to-end encryption as designed here, so that friends can see friends (by voice message to the maintainer).

Result: no exploitable hole in the primitives, the encodings, sign-in, CSRF or the relay's authorization. Findings and what became of them:

- **C1, fixed:** the invitee could "verify" by a response code, which the server can compute for keys it substituted. Only the inviter checks a response code now.
- **C2, fixed:** the inviter took the invitation ID from the server's answer. An answer about another invitation now ends the flow.
- **C3, fixed:** a malformed identity or invitation ID from the server threw instead of failing.
- **C4, fixed:** off-curve signing keys and low-order encryption keys were pinned. `strictPoint` checks the curve (Web Crypto does not); the encryption key must give a non-zero X25519 agreement.
- **C5, fixed after the review (not reviewed again):** without settings stored on the device, a pin adopts the server's copy, narrowed to the default; the server's values were not checked for their type. A value that is not the boolean or the word the protocol names now counts as the private one, and an answer about the global switch that is not a boolean changes nothing. Only pins from before the settings were kept on the device adopt anything.
- **C6:** a scan after confirming now verifies the pin and tells the server (fixed); the user's own bundle is refused as a friend (fixed); races between a stalled `confirm()` and other pin writes (fixed after the review, not reviewed again): the actions of an invitation run one at a time, in the same queue as the app's other writes to the pins, and the settings sync reads a pin again before it writes to it.
- **S1, fixed:** WebSockets that have not said `hello` count against a cap per identity (6, then `429`), so one identity cannot take every slot.
- **S2, fixed:** the sequence check came after authorization, so a repeated sequence told the sender whether a friend lets them be seen.
- **S3, fixed:** a socket opened before sign-out could still say `hello`. Connecting checks the sign-in session now.
- **S4, documented:** the server's sequence check is per connection ("Replay protection").
- **S5, documented:** whether an identity ID exists can be tested (HARDENING.md).
- **S6, fixed:** a friend redeeming an invitation destroyed it; an extreme `timestamp` overflowed. PostgreSQL tests counted as passed without a database (fixed after the review): they are ignored by a plain `cargo test`, and CI runs them with `--include-ignored`.
- **T1, fixed** (test timeout); **T2, fixed** (unit tests of the invitation flow against a fake server); **D1** and **D2**, the document corrected.

Design opinions: leave device linking and the client state out for this event, so that location keys are forward secret as intended (decided 2026-12-19: one device per identity for 40C3), and then make the signing key non-extractable (done 2026-12-19); sign inside the sealed part (decided 2026-12-19, see "Location envelope"); build the safety-number QR comparison or show fewer groups (the QR comparison is built, 2026-12-19: the safety code under "Link or short code"). Those not decided are under "Open questions".

**leisefuxX, 2026-12-20, commits `e5959e3..24eb85f`** (issue #3). Done with an AI assistant again: one pass over the crypto core (`packages/crypto`) against this document, one each over the relay and the client flows. Scope: everything under "Built since" in "How to review". Each finding says whether it was checked in the code or only read. Not run: browsers, the PostgreSQL tests, the end-to-end tests against a running relay, two phones.

Result: no hole in the cryptography. HPKE and its bindings, the signature inside the sealed part, location-key certificates, the safety code and the revocation certificate do what this document says. The findings are in the code around it, two medium (S7, C7), the rest low. The reviewer fixed S7–S8 (`94dc116`) and C7–C10 (`6d43be7`), each with a test that fails without the fix, and approved running 40C3 with this code once those were merged; they are live since 2026-12-20.

- **S7, medium, fixed:** the relay recorded the sequence of every envelope before it checked the recipient, for any ID, and never forgot it: one identity without friends could grow memory by 64 entries per message. Envelopes to an ID that is not a friend are now dropped first ("Replay protection").
- **S8, fixed:** an ended friendship sent `sharingStopped` only to a side that could see the other, so the other heard of a revocation only at its next load of the friend list. Both sides get it now.
- **S9, fixed after the review (not reviewed again):** a revoked ID could come back after a rollback to a relay without migration 0005 followed by an upgrade: loading did not drop identities that have a revocation, and revoking an ID already revoked did not delete a live identity with it. Both delete it now ("Revoking an identity").
- **S10, fixed after the review (not reviewed again):** a tombstone in the database was not replaced when the same ID was deleted again (`ON CONFLICT DO NOTHING`). One from before the key hash covered both keys (v1) accepts any encryption key, so whoever held the signing key could revoke with another encryption key, which friends' checks then refuse, and the owner's own certificate would get `404`. The database now keeps the newer tombstone, as memory did. The 40C3 database never had v1 tombstones.
- **S11:** the server took `profileVersion` up to 2^53 − 1 while the app continues a lost counter only from versions up to 2^40, so a higher version on the server froze the profile. Fixed after the review (not reviewed again): the server takes at most 2^40, and the app believes the server only below it ("Profile"). That `POST /revocations` and registration tell a signed-in client whether a known ID is revoked or exists, and that `POST /revocations` has no rate limit of its own, is now documented ("Revoking an identity"). Old location-key rows after deleting and registering an ID within one database write: harmless (same signing key, gone within 13 hours), left as is.
- **C7, medium, fixed:** a friend's new settings reached the location feed only after the server answered, so on a slow network precise positions went on to a friend just set to approximate. The device applies them first now.
- **C8, fixed:** an approximate position carried the sensor's accuracy when it was coarser than the region, which showed movement inside a room. It carries the region's radius alone ("Precision").
- **C9, fixed:** old copies of a pin could undo a revocation mark (the invitation flow, removing a friend, saving a profile). Each reads the stored pin inside its queued task now.
- **C10, fixed:** a `sharingStopped` that came before the replay state was read was lost, and the held position came back once more.
- **C11, fixed after the review (not reviewed again):** the look-alike warning appeared only in the friend list; it is on the friend's map label and card now. Names made only of invisible letters such as U+3164 or U+2800 passed the "something to see" rule; they count as invisible now ("Profile"). Names were not bidi-isolated in the app; they are now. A friend was looked up once and used after several `await`s, so a removal or revocation in that window could still let one envelope through, in either direction; sender and recipient ask again before an envelope goes out or counts ("Location envelope").
- **D3, fixed:** this document said a revocation is the one signature the server keeps; location-key certificates are kept too ("Further limitations", checklist item 8).
