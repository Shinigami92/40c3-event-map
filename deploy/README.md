# Production deployment

Two Docker Compose stacks for two hosts, as `docs/CRYPTOGRAPHY.md` ("Code delivery") requires: the static app comes from its own origin, on other infrastructure than the relay, so a breach of the relay host cannot change the code people run.

```text
phone ──HTTPS──▶ web host (Caddy)              ──HTTPS──▶ relay host (Caddy) ──▶ relay ──▶ PostgreSQL
                 map.example.org                          relay.example.org
                 /        static app                      only the web host may connect
                 /api/*   passed to the relay
```

The API stays on the app's origin under `/api`: the session cookie is `SameSite=Strict` and the Content-Security-Policy allows connections to `'self'` only.

## Images

GitHub Actions (`.github/workflows/images.yml`) builds both images on every push to `main` and publishes them to the GitHub Container Registry:

- `ghcr.io/shinigami92/40c3-event-map-web`
- `ghcr.io/shinigami92/40c3-event-map-relay`

The base images (Node, Rust, distroless, Caddy, PostgreSQL) are pinned by digest, so a rebuild uses exactly the same ones; Dependabot (`.github/dependabot.yml`) proposes updates weekly.

Tags: `latest` (main), `sha-<commit>` for every build, and the version for a `v*` release tag. Pin a deployment to `sha-<commit>` or a version with `IMAGE_TAG` in `.env`, so that what runs is what was reviewed. Each image has a signed build provenance attestation; check it before deploying:

```sh
gh attestation verify oci://ghcr.io/shinigami92/40c3-event-map-web:sha-<commit> --repo Shinigami92/40c3-event-map
```

`docker compose pull && docker compose up -d` deploys the published images; `docker compose up -d --build` builds them on the host instead.

## Web host (`deploy/web`)

The image builds the app from the checked-in repository (never from local data, see `.dockerignore`), fetches the 40C3 outline model from OpenStreetMap while building, runs the release check (no simulator) and serves the result with Caddy, which sends the security headers the build wrote and gets a certificate from Let's Encrypt.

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

The relay runs its database migrations on start. After the event (README, "After the event"), stop it and delete every identity, friendship and tombstone:

```sh
docker compose stop relay
docker compose run --rm relay delete-all-data --yes
```

## What the images contain, and what not

| Data                                  | In the web image | Why                                                                |
| ------------------------------------- | ---------------- | ------------------------------------------------------------------ |
| 40C3 outline model from OpenStreetMap | Yes              | ODbL; the app shows the attribution                                |
| Hall drawings (`events/*/halls`)      | No               | Not published until permission is confirmed (`docs/VENUE-DATA.md`) |
| c3nav data                            | No               | No stated licence                                                  |
| Schedule                              | No               | No stated licence; the app runs without it and says so             |
| Simulator, `dev-auth`                 | No               | Release checks in both image builds                                |

## Before going live

- DNS for both names, ports 80 and 443 open on both hosts.
- `WEB_PROXY_IPS` must list every public address the web host connects from (IPv4 and IPv6), or the relay refuses it.
- Both stacks enable IPv6 on their container networks; Docker must have IPv6 packet filtering on (`ip6tables`, the default since Docker 27). Then check that the relay sees real client addresses: from two different networks, sign in a few times quickly and confirm that only one of them gets `429`.
- Check the headers on the live site, for example with `curl -sI https://map.example.org/`.
- Run `node scripts/check-release.ts` against what is deployed, as `docs/HARDENING.md` ("Release checks") describes.
- Back up the `postgres` volume if identities and friendships must survive a lost host; they are deleted after the event anyway.
