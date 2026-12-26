# Event Map (working title)

A privacy-focused social 3D map for 40C3: explore the venue, see the schedule on the map, and share your location end-to-end encrypted with friends only. See [SPEC.md](SPEC.md).

Status: early development. The 40C3 map is built from OpenStreetMap hall outlines and c3nav's public map content (`NUXT_PUBLIC_EVENT_ID=40c3`); development builds still default to a **39C3 fixture** (see [docs/VENUE-DATA.md](docs/VENUE-DATA.md)). Positions between friends are end-to-end encrypted; the cryptography is independently reviewed for 40C3, not audited.

## Layout

```text
apps/web/                Nuxt 4 PWA (client-only)
apps/server/             Rust / Axum backend: encrypted location relay over WebSocket
packages/venue-model/    Generic venue model, validation, coordinate conventions, event config
packages/c3nav-adapter/  c3nav fetcher and converter → venue model
packages/venue-scene/    Three.js scene built from the venue model (levels, picking, highlighting)
packages/schedule/       Schedule (frab JSON) normalization, room → location mapping, now/next queries
packages/positioning/    Own position (by hand, device location, steps), compass heading, friend state
packages/routing/        On-device routing: navigation grid, A*, step-free routes, elevators (opt-in)
packages/simulator/      Development simulator: deterministic attendees, positioning faults, scenarios
packages/protocol/       WebSocket protocol types (generated from the server), validation, reconnecting client
packages/crypto/         Identity keys, fingerprints, safety numbers and codes, signed auth messages (docs/CRYPTOGRAPHY.md)
packages/identity/       Identity on the device (IndexedDB), registration and sign-in
packages/synthetic/      Synthetic clients: production smoke test and relay load test
events/<id>/event.json   Event configuration (39c3 = development fixture, 40c3 = target)
deploy/                  Production: Docker Compose stacks for the web host and the relay host
```

## Requirements

- Node.js ≥ 26 (`.node-version`; uses native TypeScript type stripping) and pnpm
- Rust stable
- Docker (for the local PostgreSQL; optional)

## Getting started

```sh
pnpm install

# Download 39C3 venue data from c3nav (guest access) and the schedule into .cache/
pnpm venue:fetch --event 39c3

# Convert to the venue model; writes .cache/venue-data/39c3/venue.json,
# per-level SVG previews, and apps/web/public/generated/venue-39c3.json
pnpm venue:build --event 39c3

# Normalize the schedule and place its rooms on the map; writes
# apps/web/public/generated/schedule-39c3.json
pnpm schedule:build --event 39c3

pnpm dev:web            # web app on http://localhost:3040
cargo run -p event-map-server   # backend on 127.0.0.1:8080 (GET /health, /ws)
```

The 40C3 venue (Hamburg Messe) combines two sources (see `docs/VENUE-DATA.md`): hall outlines from OpenStreetMap with facts recorded by hand in `events/40c3/venue-facts.json`, and on top the public content of [c3nav's 40C3 map](https://40c3.c3nav.de/): assemblies, stages, stairs, escalators, elevators and points of interest. It has no walls and doors. The same commands work with `--event 40c3`; start the app with `NUXT_PUBLIC_EVENT_ID=40c3 pnpm dev:web` to load it. The map then credits both sources, which must stay visible.

Without `DATABASE_URL` the server keeps everything in memory and forgets identities and friendships when it stops. To keep them, start the local PostgreSQL (`compose.yaml`, port 5432 on localhost only, development credentials) and point the server at it:

```sh
pnpm db:up
DATABASE_URL=postgres://event_map:event_map@127.0.0.1:5432/event_map cargo run -p event-map-server
pnpm db:down            # stops it; the data stays in the Docker volume
```

### On a phone

The compass (follow view, 🧭 in the level bar) needs HTTPS. `pnpm dev:web:phone` serves the app to your local network over HTTPS with a self-signed certificate; open the printed network URL (`https://<your computer's IP>:3040`) on the phone, which must be on the same Wi-Fi. The browser warns about the certificate once; on iOS tap "Show Details" and "visit this website". iOS asks for motion and orientation access when you turn the follow view on. The dev server is then reachable by everyone on that network, so stop it when you are done.

The QR scanner needs HTTPS too. Identities and friends need the server to accept the phone's origin, which is part of every signed sign-in: start it with `ALLOWED_ORIGINS=https://<your computer's IP>:3040,http://localhost:3040 cargo run -p event-map-server`. To try invitations alone, use the phone and a desktop browser as the two friends.

### Production build, offline and installing

`pnpm --filter @event-map/web build` writes the static app to `apps/web/.output/public`, including the service worker (`sw.js`): after one visit the map and the schedule work offline, and a new build shows an "Update" chip. `pnpm preview:web` serves that build on http://localhost:3040 and passes `/api` to the local server (start it with `ALLOWED_ORIGINS=http://localhost:3040`, the default). Service workers need a trusted certificate, so on a phone they only work once the app is deployed with a real one; installing to the Home Screen works without it.

The build also writes `apps/web/.output/security-headers.json`: the Content Security Policy (with the hash of this build's inline script), HSTS and the other headers the host must send with every response of the static app (docs/HARDENING.md, "Security headers"). The policy is in every page as a `<meta>` tag as well. `pnpm preview:web` sends these headers, all but HSTS, so a build can be checked against them locally; a script or style the policy blocks shows up in the browser console.

## Web app URL parameters

- `?now=2025-12-28T14:00:00%2B01:00` sets the simulated clock. Without it, the clock is live; development builds start on day 2 at 14:00 outside the event. The schedule panel changes it ("Map shows … Change"); its day tabs list each day's talks and move a picked time along.
- `?location=<id, slug or Hub UUID>` selects a location and switches to its floor, for example `?location=sos-e`.
- `?event=<schedule event GUID>` opens an event and shows its location.
- `?sim=<scenario>&seed=<n>&speed=<factor>&server=<model|real>` (development only) loads a simulator scenario, for example `?sim=connection-loss&seed=3&speed=5`.

## Simulator

`pnpm dev:web` includes a development simulator ("Simulator" in the header, "Sim" on phones). `EVENT_MAP_SIMULATOR=0 pnpm dev:web` (or `dev:web:phone`) leaves it out, to see the app as production builds show it. It runs simulated friends through the venue with seeded, repeatable movement and positioning faults, and feeds their positions into the friend list, next to the real friends of the encrypted feed. Scenarios follow SPEC.md §8.5; the panel lists the one not built yet (linked devices). Messages pass through simulated network connections (latency, jitter, loss, duplicates, dropped connections with reconnect backoff) and a model of the server (presence, held last known positions, message checks, crashes); the panel controls both.

With **server: real** in the panel (or `&server=real` in the URL) the simulated attendees go through the local server instead of the model: start it with `cargo run -p event-map-server --features dev-auth`; `nuxt dev` proxies it at `/api` (`EVENT_MAP_SERVER` changes the target, default `http://127.0.0.1:8080`). It runs in real time, and the simulated positions are sent **unencrypted** (the simulated attendees have no keys), so it works only with a local `dev-auth` server. The app's own feed between real friends is end-to-end encrypted. `pnpm test:server` builds the server, starts it and runs the same path from Node.

Production builds (`pnpm --filter @event-map/web build`) contain no simulator code. To test a static build with the simulator, build with `EVENT_MAP_SIMULATOR=1`, and never deploy that build. Before deploying, `node scripts/check-release.ts --web apps/web/.output/public --server target/release/event-map-server` fails if the web build contains the simulator or the HPKE library's X25519 in JavaScript, or the server was built with `dev-auth`; CI runs it on every push. A server without `dev-auth` also refuses the simulator's unencrypted positions.

## Field recorder

`pnpm dev:web` (also with `EVENT_MAP_SIMULATOR=0`) has a field recorder for tests in the venue ("Recorder" in the header, "Rec" on phones). It records location fixes, the orientation and compass, the accelerometer (with and without gravity) and gyroscope (every motion event, about 60 a second) and steps, every position set by hand as the true one, and notes, and keeps the screen on. The phone saves the recording every few seconds; **Send to Mac** stores it in `.cache/field-logs/` of the development machine, **Share** hands it to AirDrop or Files. The logs contain real coordinates: they stay out of git, and production builds contain neither the recorder nor its route (`scripts/check-release.ts` checks). The format is `apps/web/field/log.ts`.

## Server

The server relays encrypted location envelopes between friends over `/ws` (SPEC.md §12–13). It never decrypts them, keeps them only in memory, and never logs them. It checks the authorization conditions of §11, message age, sequence numbers, the exact length of an envelope and a per-connection rate limit, holds the last known position per friend for the sender's retention, and announces presence with a 15 s TTL. The WebSocket handshake needs an allowed `Origin` (`ALLOWED_ORIGINS`, comma-separated, default `http://localhost:3040`) and a session cookie.

What the app and the server keep, for how long and what they cannot protect is explained for users in [docs/PRIVACY.md](docs/PRIVACY.md).

Identities sign in by challenge-response with their Ed25519 key (`/auth/*`, `docs/CRYPTOGRAPHY.md`): the app creates the keys on the device (Friends panel), keeps them in IndexedDB and gets a `__Host-session` cookie. Friends connect through invitations (`/invitations`, `/friends`): a QR code scanned in both directions, or a link or short code followed by comparing a safety number. Sign-in and invitation requests are rate-limited per client address, per identity and over all (`apps/server/src/limits.rs`, `docs/HARDENING.md`). Behind a reverse proxy, set `CLIENT_ADDRESS_HEADER` to the header it puts the client address into (for example `X-Forwarded-For`; the server uses the last entry, the one the proxy added) and make sure the server is reachable only through that proxy; without it, connections from loopback count only against the global limit. Each side chooses per friend whether to share (precisely or only the room or area, with or without a last known position) and whether to see them, and can stop sharing with everyone at once (`/friends/{id}/permissions`, `/sharing`); the server enforces it. Friends who verified each other exchange positions end-to-end encrypted (`docs/CRYPTOGRAPHY.md`): each device makes a new location key every 12 hours and uploads its signed certificate (`PUT /location-keys`), the server hands it to verified friends, and positions are encrypted to it on the sender's device, one envelope per friend. An optional display name and symbol go to verified friends the same way (`PUT /profiles`); the server keeps the latest ciphertext per pair in memory. The identity of a lost phone is revoked for good with a revocation code the app offers when the identity is created (`POST /auth/revoke`); friends' apps ask for the signed notice (`POST /revocations`) and check it against the key they pinned. Design and code are independently reviewed (docs/CRYPTOGRAPHY.md, "Review log"); the project must not be called audited.

With `DATABASE_URL`, identities (ID, public keys, the sharing switch, the day of the last sign-in) and friendships (verifications and both sides' permissions) are kept in PostgreSQL (`apps/server/src/store.rs`, migrations in `apps/server/migrations/`, SPEC.md §14). Memory stays authoritative while the server runs, so revoking takes effect at once even if the database is slow; a single writer copies each change right after it happens, retries when the database is unreachable and flushes on shutdown, so a crash can lose only the last moments of changes. Sessions, invitations, presence and held positions stay in memory: after a restart the app signs in again by itself, and open invitations have to be created again. The server applies the migrations at startup; set `RUN_MIGRATIONS=false` when a separate database owner applies them and the server's role may only read and write rows. Identities without keys (`dev-auth`) are never stored. Only one server may use the tables at a time: it holds a PostgreSQL advisory lock while running, and a second one refuses to start.

People delete their identity in the app (Friends → Delete identity): `DELETE /auth/identity` ends all their friendships, closes their connections and deletes their row, and only then does the app delete the keys on the device. Identities that have not signed in for 60 days are deleted the same way (checked hourly; `DELETE_INACTIVE_AFTER_DAYS`, `0` keeps them). The server keeps only the day of the last sign-in for this. If such a person opens the app again, it registers the same identity again, but their friendships are gone. For local development, `cargo run -p event-map-server --features dev-auth` adds `POST /dev/identities` (creates a synthetic identity and signs the browser in) and `POST /dev/friendships` (`{"a": id, "b": id}`). Anyone can use them, so never deploy a `dev-auth` build.

The protocol types are defined once in `apps/server/src/protocol.rs`. `cargo test` writes the TypeScript versions to `packages/protocol/src/generated/`; commit them, CI fails when they are out of date.

## Checks

```sh
pnpm format:check && pnpm typecheck && pnpm test
pnpm test:server   # simulator through the real server (needs Rust)
pnpm smoke <app URL>   # a deployment, with synthetic identities (deploy/README.md)
pnpm load-test     # a local release build of the relay under load (docs/RUNBOOK.md)
cargo fmt --all -- --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo clippy --all-targets --features dev-auth -- -D warnings && cargo test --features dev-auth
```

A plain `cargo test` reports the PostgreSQL tests (`apps/server/tests/postgres.rs`) as ignored. To run them, start the database with `pnpm db:up` and use `DATABASE_URL=postgres://event_map:event_map@127.0.0.1:5432/event_map cargo test -- --include-ignored`. Each test uses its own schema and drops it. CI runs them against a PostgreSQL service.

## Releases

For 40C3, `main` is production: every commit on `main` whose checks pass is live at https://40c3.event-map.antifa.pink a few minutes later, and a revert rolls it back ([deploy/README.md](deploy/README.md), "40C3: `main` is production"). Elsewhere what runs in production is a release: a tag `v<major>.<minor>.<patch>` on `main`. Pushing one runs the checks, publishes both images as that version and then the GitHub release ([deploy/README.md](deploy/README.md), "Releases"):

```sh
git tag v1.2.3 && git push origin v1.2.3
```

## Event shutdown

Running the event and shutting it down step by step: [docs/RUNBOOK.md](docs/RUNBOOK.md). After the event (SPEC.md §19, "Event shutdown"), `INVITATIONS_CLOSED=true` stops new friendships; then stop the server and delete every identity and friendship:

```sh
DATABASE_URL=… event-map-server delete-all-data --yes
```

It refuses while a server is running on the database, which would otherwise write its memory back. Sessions, invitations, presence and held positions live only in the server's memory and are gone once it stops. Remove database backups made before the deletion as well.

## License

Copyright (C) 2026 Shinigami92 and the Event Map contributors.

Event Map is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

The AGPL also covers use over a network: whoever runs a modified version for others must offer them its source code. The app links to its source in the welcome screen; a deployment of a changed version must point that link to its own source (`NUXT_PUBLIC_SOURCE_URL` when building the app).

The license covers the code. The data the app shows has its own terms, below.

## Data licensing

The c3nav map data and schedule content have no stated license. For 40C3 the c3nav team has allowed this app to redistribute the guest-visible map data with attribution (docs/VENUE-DATA.md, "Permission"), and Shinigami92 confirmed on 2026-12-26 that the app may show the public 40C3 schedule; the web image fetches both while it is built. That does not cover the 39C3 data. Downloaded and generated data lives only in gitignored paths (`.cache/`, `apps/web/public/generated/`) and must never be committed, nor deployed publicly without permission. Building the web app currently copies `public/generated/` into the build output, so do not deploy a local build.

The interface icons are from [Lucide](https://lucide.dev) (ISC license, © Lucide Contributors). `unplugin-icons` compiles them into the app at build time from `@iconify-json/lucide`; the app never loads icons from the Iconify servers.
