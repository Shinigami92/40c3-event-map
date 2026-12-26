# Production deployment

Two Docker Compose stacks for two hosts, as `docs/CRYPTOGRAPHY.md` ("Code delivery") requires: the static app comes from its own origin, on other infrastructure than the relay, so a breach of the relay host cannot change the code people run.

```text
phone ──HTTPS──▶ web host (Caddy)              ──HTTPS──▶ relay host (Caddy) ──▶ relay ──▶ PostgreSQL
                 map.example.org                          relay.example.org
                 /        static app                      only the web host may connect
                 /api/*   passed to the relay
```

The API stays on the app's origin under `/api`: the session cookie is `SameSite=Strict` and the Content-Security-Policy allows connections to `'self'` only.

## 40C3: `main` is production

For 40C3 the hosts behind https://40c3.event-map.antifa.pink deploy `main`, not releases: every commit on `main` whose checks all pass is live a few minutes later, typically 5–10. Nobody has to do anything for it. Pull requests, other branches and `v*` tags are not deployed; releases ("Releases") are for other deployments.

The deployment runs outside this repository, on infrastructure of its own. For the newest commit on `main` it

1. waits until all check runs of the commit have finished, and deploys nothing while one of them failed (it checks again every 15 minutes, so running the failed job again is enough);
2. needs both images `sha-<commit>` in the registry, and verifies their provenance: built by `.github/workflows/images.yml` on `refs/heads/main` from exactly this commit;
3. runs `docker compose up --wait` on both hosts, with `deploy/web` and `deploy/relay` from that commit and the images pinned by digest. Only changed containers are recreated, PostgreSQL keeps running, and `--wait` waits until the health checks pass.

Only the newest commit counts: commits in between are skipped, and while the newest is red, the last green one stays live. Web and relay host update independently, up to about two minutes apart.

What follows from that:

- **`deploy/` goes live with the commit**, the compose files and the Caddyfiles included.
- **A new required variable** (`${FOO:?…}`) has to be set on the hosts before the commit that needs it reaches `main`; otherwise `compose up` fails and the old containers keep running. The hosts set the variables in "Environment variables" below. A new variable with a default (`${FOO:-…}`) needs nothing.
- **Keep the image workflow as it is**: the file name `images.yml`, the tag `sha-<full commit>` and the provenance attestation, which the verification depends on. The hosts are amd64.
- **Keep the web image on the official `caddy` image**, with its Caddyfile at `/etc/caddy/Caddyfile`: the web host imports that file unchanged and only adds to it (a redirect from `www.`).
- **Health checks have to mean it.** There is no automatic rollback: an image that passed CI but does not become healthy on a host leaves the service down until a newer commit arrives.
- **For a minute or two, the new web app can run with the old relay**, or the other way round: keep changes to what app and relay send each other backward compatible, or deploy them in two steps. Migrations run when the relay starts.

**Refreshing the map and the schedule:** the web image fetches c3nav's map and the talk schedule each time it is built, so every push brings the current ones; between pushes, changed talks do not reach the app. When nothing else changed, an empty commit is enough: `git commit --allow-empty -m "chore: refresh the map and the schedule" && git push`. If c3nav, OpenStreetMap or the schedule cannot be reached, the image build fails and the last version stays live; run it again later. To deploy without one of them, remove `c3nav` from `venueSource` (`docs/VENUE-DATA.md`, "c3nav overlay") or the whole `schedule` in `events/40c3/event.json`; without a schedule the app says so. The build log lists the rooms it could not place on the map.

A bad commit is rolled back with a revert on `main`, which goes out like any other commit; to stop the deployment at once or pin an older commit, ask whoever runs the hosts (`docs/RUNBOOK.md`, "Rollback").

## Images

GitHub Actions (`.github/workflows/images.yml`) builds both images on every push to `main` and for every release, and publishes them to the GitHub Container Registry:

- `ghcr.io/shinigami92/40c3-event-map-web`
- `ghcr.io/shinigami92/40c3-event-map-relay`

The base images (Node, Rust, distroless, Caddy, PostgreSQL) are pinned by digest, so a rebuild uses exactly the same ones; Dependabot (`.github/dependabot.yml`) proposes updates weekly.

| Tag            | What it is                                                             |
| -------------- | ---------------------------------------------------------------------- |
| `1.2.3`        | The release `v1.2.3` ("Releases").                                     |
| `latest`       | The newest release, pre-releases left out.                             |
| `main`         | The newest build of `main`; it changes with every push.                |
| `sha-<commit>` | One build of `main`, for the last commit of each push: what 40C3 runs. |

Pin a deployment with `IMAGE_TAG` in `.env`: to a version, so that what runs is what was released, or as at 40C3 to `sha-<commit>`. Each image has a signed build provenance attestation; check it before deploying, here that the image was built by this repository's image workflow from the release tag, or from a commit on `main`:

```sh
gh attestation verify oci://ghcr.io/shinigami92/40c3-event-map-web:1.2.3 --repo Shinigami92/40c3-event-map \
  --signer-workflow Shinigami92/40c3-event-map/.github/workflows/images.yml --source-ref refs/tags/v1.2.3

gh attestation verify oci://ghcr.io/shinigami92/40c3-event-map-web:sha-<commit> --repo Shinigami92/40c3-event-map \
  --signer-workflow Shinigami92/40c3-event-map/.github/workflows/images.yml --source-ref refs/heads/main \
  --source-digest <commit>
```

`docker compose pull && docker compose up -d` deploys the published images; `docker compose up -d --build` builds them on the host instead.

## Releases

Outside 40C3 ("40C3: `main` is production"), what goes live is a release: a tag `v<major>.<minor>.<patch>` on `main`, such as `v1.2.3`. `v1.2.3-rc.1` (also `alpha`, `beta`) is a pre-release, to try on a staging host. The tag alone is the version; the `version` fields in `package.json` and `Cargo.toml` stay `0.0.0`.

Relay and web app of one release belong together, so the number says what a deployment has to expect: raise the minor version when the release adds a database migration or changes what app and relay send each other (rolling back then needs `docs/RUNBOOK.md`, "Rollback"), the patch version otherwise.

To release what is on `main`:

```sh
git switch main && git pull
git tag v1.2.3
git push origin v1.2.3
```

The tag starts `.github/workflows/release.yml`, which

1. refuses a tag that is not such a version or whose commit is not on `main`,
2. runs all the checks of CI on that commit,
3. builds and attests both images and publishes them as `1.2.3`, and as `latest` unless it is a pre-release,
4. publishes the GitHub release, with the digests of both images and the commits since the release before.

The GitHub release comes last: where one is published, both images of that version exist. A failed run can be run again. Publishing a release on GitHub's releases page with a new tag starts the same workflow, which then adds the images to the text written there. Never move or reuse a version's tag; a fix is a new version.

To deploy a release, each host needs its files of that version (`compose.yaml`, and on the relay host the Caddyfile) and the images, on both hosts at the same time:

```sh
git fetch --tags && git checkout v1.2.3
# .env: IMAGE_TAG=1.2.3
docker compose pull && docker compose up -d
```

An automated deployment belongs in `release.yml`, as a job after `release`: it then runs only when the images are published and attested, and gets the version and both digests from the jobs before it (`needs.version.outputs.version`, `needs.images.outputs.web` and `.relay`). A separate workflow `on: release` does not start, because GitHub starts no workflow for what another one did with its own token. Keep the hosts' credentials in a GitHub environment that only `v*` tags may use, so that nothing but a release reaches them.

## Web host (`deploy/web`)

The image builds the app from the checked-in repository (never from local data, see `.dockerignore`), fetches the hall outlines from OpenStreetMap and the map content from c3nav while building, runs the release check (no simulator) and serves the result with Caddy, which sends the security headers the build wrote and gets a certificate from Let's Encrypt.

```sh
cd deploy/web
cp .env.example .env    # WEB_DOMAIN, RELAY_UPSTREAM
docker compose pull && docker compose up -d
```

## Relay host (`deploy/relay`)

The relay is built without `dev-auth`; the image build runs the release check on the binary. PostgreSQL sits on an internal network that only the relay can reach. Caddy accepts connections only from the web host (`WEB_PROXY_IPS`) and passes on the client address the web host sent, which the relay's rate limits use; nobody else can set it.

```sh
cd deploy/relay
cp .env.example .env    # RELAY_DOMAIN, WEB_DOMAIN, WEB_PROXY_IPS, POSTGRES_PASSWORD
docker compose pull && docker compose up -d
```

The relay runs its database migrations on start. The version with end-to-end encrypted positions adds the table `location_keys` (migration 0004) and the route `PUT /location-keys`, and changes the format of location envelopes: deploy relay and web app of the same version together. It needs no new environment variable. The version with display names adds the route `PUT /profiles` and no migration: profiles are kept in memory only. The version with revocation adds the table `revoked_identities` (migration 0005) and the routes `POST /auth/revoke` and `POST /revocations`.

After the event (`docs/RUNBOOK.md`, "After the event"), close invitations, stop it and delete every identity, friendship, tombstone and revocation:

```sh
docker compose stop relay
docker compose run --rm relay delete-all-data --yes
```

## Environment variables

Relay host (`deploy/relay/.env`):

| Variable                     | Meaning                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `RELAY_DOMAIN`               | This host's name; Caddy gets its certificate for it.                                             |
| `WEB_DOMAIN`                 | The app's host name; the only origin the relay allows (`ALLOWED_ORIGINS`).                       |
| `WEB_PROXY_IPS`              | The web host's public addresses, space-separated; nobody else may connect.                       |
| `POSTGRES_PASSWORD`          | URL-safe; part of the relay's `DATABASE_URL`.                                                    |
| `DELETE_INACTIVE_AFTER_DAYS` | Identities not signed in for this many days are deleted (default 60, `0` keeps them).            |
| `INVITATIONS_CLOSED`         | `true` after the event: no new invitations; existing friendships keep working.                   |
| `RUST_LOG`                   | Log levels (default `info`); `debug` while looking for a fault, then back.                       |
| `IMAGE_TAG`                  | The images to run: a release such as `1.2.3`, or `sha-<commit>` ("Images"); `latest` without it. |

The relay itself also reads `BIND_ADDR` (default `127.0.0.1:8080`; the image sets `0.0.0.0:8080`), `DATABASE_URL` (without it, memory only), `RUN_MIGRATIONS` (`false` when someone else applies them), `ALLOWED_ORIGINS` (comma-separated), `CLIENT_ADDRESS_HEADER` (the header the reverse proxy puts the client address in), `RUST_LOG` (log levels) and `LOG_FORMAT` (`json` for one JSON object per line). `deploy/relay/compose.yaml` sets them; `RUST_LOG` comes from `.env`.

Web host (`deploy/web/.env`): `WEB_DOMAIN`, `RELAY_UPSTREAM` (the relay host's URL) and `IMAGE_TAG`. A changed version of the app sets `NUXT_PUBLIC_SOURCE_URL` when building, so that it links to its own source (README, "License").

## Health, logs and monitoring

- `GET /api/health` answers `{"status":"ok"}` when the relay runs; `GET /api/ready` answers `{"status":"ready"}` when it also reaches the database, `503` otherwise. Neither says anything else.
- The relay container's health check runs `event-map-server healthcheck`, which asks `/ready` (the image has no shell or curl); `docker compose ps` shows the result.
- The relay logs JSON and, once a minute, a status line with totals only (connections, identities online, identities, friendships, location keys, profiles, held positions, open invitations, revoked identities, pending database writes). Docker keeps at most 5 × 10 MB of logs per container. Caddy logs no requests.
- On `docker compose stop` the relay closes every WebSocket (clients reconnect with backoff) and writes what is left to the database; `stop_grace_period` gives it 30 s.

What to watch and what to do when something goes wrong: `docs/RUNBOOK.md`.

## Smoke test and load test

From any machine with this repository and Node:

```sh
pnpm smoke https://map.example.org   # production, with synthetic identities it deletes again;
                                     # two of them exchange an end-to-end encrypted message
pnpm load-test                       # a local release build with dev-auth; see docs/RUNBOOK.md
```

## What the images contain, and what not

| Data                                  | In the web image | Why                                                                |
| ------------------------------------- | ---------------- | ------------------------------------------------------------------ |
| 40C3 outline model from OpenStreetMap | Yes              | ODbL; the app shows the attribution                                |
| Hall drawings (`events/*/halls`)      | No               | Not published until permission is confirmed (`docs/VENUE-DATA.md`) |
| c3nav's 40C3 map, guest-visible       | Yes              | The c3nav team allowed it, with attribution (`docs/VENUE-DATA.md`) |
| c3nav's 39C3 map                      | No               | Development fixture; the permission does not cover it              |
| 40C3 schedule                         | Yes              | Public feed; cleared for the app on 2026-12-26 (README, "Data")    |
| Simulator, `dev-auth`                 | No               | Release checks in both image builds                                |

## Before going live

- DNS for both names, ports 80 and 443 open on both hosts.
- `WEB_PROXY_IPS` must list every public address the web host connects from (IPv4 and IPv6), or the relay refuses it.
- Both stacks enable IPv6 on their container networks; Docker must have IPv6 packet filtering on (`ip6tables`, the default since Docker 27). Then check that the relay sees real client addresses: from two different networks, sign in a few times quickly and confirm that only one of them gets `429`.
- Check the headers on the live site, for example with `curl -sI https://map.example.org/`.
- Run `node scripts/check-release.ts` against what is deployed, as `docs/HARDENING.md` ("Release checks") describes.
- Run `pnpm smoke https://<WEB_DOMAIN>` and fix what fails.
- Make a backup and try restoring it (`docs/RUNBOOK.md`, "Backup and restore"), if identities and friendships must survive a lost host; they are deleted after the event anyway.
