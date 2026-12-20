# Hardening

Protection of the server and the web app that is not part of the cryptographic design: limits against abuse, security headers, release checks. The cryptography is in [CRYPTOGRAPHY.md](CRYPTOGRAPHY.md).

## Rate limits

Identities are cheap, so limits per identity alone do not stop abuse, and a single global limit lets one person block everyone. Each limit therefore exists at three levels (`apps/server/src/limits.rs`):

- **Per client address.** IPv4 by address; IPv6 by /64, and also by /56 and /48 with 4× and 16× the limit, so that rotating through the 65,536 /64s of an easily obtained /48 gains little. The address comes from the connection or, behind the reverse proxy, from the last entry of its forwarded-address header (`CLIENT_ADDRESS_HEADER`), the only one the proxy vouches for. The server keeps no addresses: a bucket is keyed by a hash of the address group with a random key that exists only in the running process, and is dropped once it has refilled. Loopback connections without a forwarded address count only against the global ceiling.
- **Per identity**, where there is one: invitation creation, redemption, new sessions (counted only after the signature was checked, so nobody else can use up an identity's sign-ins) and sign-in challenges.
- **A global ceiling** as the last backstop, high enough that reaching it needs many addresses.

This covers challenges, registration, sign-in, sign-out, deletion, revocation, invitation creation and redemption. Registrations, anonymous challenges and sign-ins have separate ceilings, so that a flood of new identities cannot keep existing ones out: a client asks for a sign-in challenge with its identity ID (`POST /auth/challenge` with `{ identityId }`), which counts against the sign-in ceiling while that identity has sign-in challenges left (20, then one a minute); after that, or for an unknown ID, it counts as anonymous, so knowing someone's ID gains nothing. The other way round is possible and accepted: whether an ID exists can be tested, by the answers to challenges once the anonymous ones are used up, and by registration (`409` for an ID in use or deleted). An ID is random, and a database dump reveals them all anyway. The server holds at most 200,000 identities.

The limits per address are generous, because many people share one address (mobile carriers, the event network). Short-code guessing is bounded by the global redemption ceiling (CRYPTOGRAPHY.md, "Link or short code").

## Live connections

Bounded so that one identity cannot tie up the relay (`apps/server/src/hub.rs`): at most 6 open WebSocket connections per identity (a new one closes the one heard from longest ago), at most 6 more per identity that have not said `hello` yet (more get `429`), and 20,000 in all (more get `503`); messages per connection (10/s, bursts of 20) and per identity over all its connections (20/s, bursts of 40); at most 64 envelopes per location message, one per recipient. Each redeemed but unconfirmed invitation counts against a cap per identity, and both sides have 10 minutes to confirm. Location keys (`apps/server/src/location_keys.rs`): at most 4 unexpired certificates per identity, 4 uploads at once and then one an hour; the certificate the server already has costs nothing. A location envelope's ciphertext must have exactly its 215 characters, so the relay carries nothing else. Profiles (`apps/server/src/profiles.rs`): at most 64 per request, 6 requests at once per identity and then one a minute; a profile's ciphertext must have exactly its 368 characters, and the server keeps one per friend pair and direction, only between friends verified both ways, so they are bounded by the number of friendships. Revocations (`apps/server/src/auth.rs`, `revocations.rs`): `POST /auth/revoke` needs no session and counts against the same limits as sign-out and deletion; it keeps a record only for an identity that is or was registered with the keys the certificate names, so records are bounded by registrations. Unknown IDs and other keys get the same answer. A signed-in client asks about at most 64 IDs per `POST /revocations`; the answer confirms a revocation only for an ID the asker already knows, as a registration with that ID does (`410`).

## Security headers

Generated with every build (`apps/web/security-headers`): the build writes them to `apps/web/.output/security-headers.json` for the host to send (`scripts/caddy-headers.ts` turns them into Caddy configuration), and puts the policy into every page as a `<meta>` tag too, so that it also holds for pages the service worker serves.

- `Content-Security-Policy: default-src 'none'; script-src 'self' 'sha256-…'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types vue event-map`. The hash is that of Nuxt's inline runtime config, which changes with every build; the meta tag leaves out `frame-ancestors`, which browsers ignore there. The only Trusted Types policies are Vue's and the app's own, which admits the service worker URL and nothing else. Zod runs without generated code (`jitless`).
- `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`.
- `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`.
- `Permissions-Policy` allowing camera, motion sensors and geolocation only for the app itself, and no microphone, payment, USB or screen capture.
- The relay's own responses carry `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `nosniff`, `no-referrer` and `Cache-Control: no-store`; HSTS for it comes from the reverse proxy.

## Release checks

- CI builds the production web app and the release server and runs `scripts/check-release.ts`, which fails if the web output contains `dev-unencrypted-v1` or `/dev/identities` (the simulator) or if the server was built with `dev-auth`. The Docker images run the same check, and a release runs both again on its tag (deploy/README.md, "Releases").
- The same check fails if the web output contains the HPKE library's X25519 in JavaScript: the app must do X25519 only in the browser's Web Crypto (CRYPTOGRAPHY.md, "The HPKE library").
- A server without `dev-auth` rejects envelopes whose ciphertext decodes to the development format (`{"format":"dev-…`). The end-to-end receive path never falls back to the development decoder.
- Dependencies: pinned versions with lockfile integrity; review the diff of crypto-relevant packages (`@hpke/core`, `ed25519-dalek`) on every upgrade. Base images are pinned by digest (deploy/README.md).

## Containers

The Compose files (`deploy/*/compose.yaml`) give each container only what it needs:

- No capabilities, except `NET_BIND_SERVICE` for the two Caddys; `no-new-privileges`; a read-only root filesystem, with a tmpfs where a process writes outside its volumes.
- The relay runs as `nonroot` (distroless). PostgreSQL runs as `postgres` from the start, so that its entrypoint needs no capabilities to change user; Caddy runs as root without capabilities.
- A process limit (`pids_limit`) on every container, so that a runaway process cannot exhaust the host.
- The relay may open 65,536 files. Docker's default soft limit is 1024 and the relay does not raise it, so it would refuse connections at about a thousand WebSockets, far below its cap of 20,000 ("Live connections"). Caddy raises its own limit.
- Caddy runs without its admin API (`admin off`); nothing reloads the configuration at run time.
- PostgreSQL's network is internal: the database has no way out and only the relay reaches it.
- Memory limits depend on the host and are left to the operator, for example in a `compose.override.yaml`.

## Ed25519 across engines

Measured with the negative vectors in `packages/crypto/test-vectors/v1.json` (`ed25519Negative`, derived by `ed25519-negative.ts`) in December 2026. The client's own checks (CRYPTOGRAPHY.md, "Primitives") make every engine behave like the server.

| Vector                                          | Server (`verify_strict`) | Node 26 | Chrome 159  | Safari 27.2 (WebKit) |
| ----------------------------------------------- | ------------------------ | ------- | ----------- | -------------------- |
| `S + L` instead of `S` (malleable)              | rejects                  | rejects | rejects     | rejects              |
| mixed-order `R` (passes only with the cofactor) | rejects                  | rejects | rejects     | rejects              |
| identity point as key, `S = 0`                  | rejects                  | rejects | **accepts** | **accepts**          |
| key of order 8, `S = 0`                         | rejects                  | rejects | **accepts** | **accepts**          |
| identity key encoded as `y = p + 1`, `S = 0`    | rejects                  | rejects | **accepts** | rejects              |

A non-canonical encoding of a point of large order would need its discrete logarithm to sign with, so no vector can exist for it; the client refuses it anyway.

## X25519 across engines

RFC 9180 §7.1.4 requires that an all-zero X25519 result is refused. The HPKE library leaves that to the engine (CRYPTOGRAPHY.md, "The HPKE library"). Measured in December 2026 with the seven low-order points of RFC 7748 (`locationNegative.lowOrderKeys` in the test vectors: 0, 1, the two points of order 8, and `p − 1`, `p`, `p + 1`), through `deriveBits` and through the library's `seal` and `open`:

| Engine                          | Low-order public key                 | RFC 9180 vector A.1.1 | Opens with a non-extractable key pair |
| ------------------------------- | ------------------------------------ | --------------------- | ------------------------------------- |
| Node 26.13                      | `deriveBits` fails, all seven        | reproduced            | yes, exports only the public key      |
| Chromium 151 (Playwright)       | `deriveBits` fails, all seven        | reproduced            | yes, exports only the public key      |
| Firefox 152 (Playwright)        | `importKey` already fails, all seven | reproduced            | yes, exports only the public key      |
| WebKit 27.2 (Playwright, macOS) | `deriveBits` fails, all seven        | reproduced            | yes, exports only the public key      |
| Safari 27.2 on an iPhone        | `deriveBits` fails, all seven        | reproduced            | yes, exports only the public key      |

The same points with the top bit set are not of low order (RFC 7748 masks the bit) and give a non-zero result. The client checks for the all-zero result itself, so an engine that hands it out changes nothing; a test replaces `deriveBits` with one that does.

Storing the keys was measured on the same iPhone (2026-12-19), because Playwright's WebKit does not show what Safari on a phone does. An X25519 key put into IndexedDB as a `CryptoKey` comes back as `null`, in the same page load and after a reload, in every form tried: a non-extractable pair, an extractable pair, and the private key alone. The private key as a JWK comes back, imports as non-extractable and gives a 32-byte agreement. An Ed25519 pair with a non-extractable private key comes back as it was stored. This is why the identity's X25519 key and every location key are kept as a JWK, and the signing key is not (CRYPTOGRAPHY.md, "Storage on the device").

## Other threats

| Threat                             | Mitigation                                                                                                    | Remaining risk                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Flooding (sign-in, invitations)    | Limits per address, per identity and global                                                                   | a large botnet                                             |
| Development features in production | Release checks, server rejects development payloads, `dev-auth` off                                           | none if the checks run                                     |
| Supply chain (npm, crates, build)  | Pinned versions and digests, lockfile integrity, diff review, reproducible builds                             | a compromised dependency acts like malicious code delivery |
| Fake posters or look-alike sites   | The in-app scanner ignores the origin in a scanned code and redeems only with this app's server; HSTS preload | users who open a look-alike site in the browser            |
| Operator logs                      | No tokens, IDs, ciphertexts or positions in logs                                                              | IP addresses in the proxy's logs                           |
| Camera misuse                      | Camera only for QR scanning, only while the scanner is open                                                   | none known                                                 |
