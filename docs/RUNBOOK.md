# Event-day runbook

What to check and what to do while Event Map runs at the event (SPEC.md §19). The setup itself is in `deploy/README.md`; commands below run in `deploy/relay` or `deploy/web` on the respective host unless they say otherwise.

## What the system is

- **Web host:** Caddy serves the static app and passes `/api` to the relay host. No state.
- **Relay host:** the relay (`event-map-server`), PostgreSQL, and a Caddy front that only the web host may reach.
- **In the relay's memory only:** sessions, invitations, presence, held last known positions. A restart loses them by design: apps sign in again and reconnect by themselves, friends' last known positions disappear until the next update.
- **In PostgreSQL:** identities (public keys, the sharing switch, the day of the last sign-in) and friendships with their permissions. No positions, ever.

## Before the event

1. Deploy on both hosts. At 40C3 that happens by itself for every commit on `main` whose checks pass (`deploy/README.md`, "40C3: `main` is production"); elsewhere deploy a release, pinned to its version (`IMAGE_TAG=1.2.3`), and verify its attestation (`deploy/README.md`, "Images" and "Releases").
2. Run the release check against what is deployed (`docs/HARDENING.md`, "Release checks").
3. Run the smoke test against production from a machine outside both hosts:

   ```sh
   pnpm smoke https://map.example.org
   ```

   It registers three synthetic identities, makes two of them friends by the QR flow, and exchanges between them what the app exchanges, sealed and opened with the app's own code: a location key, an encrypted position that names no place, and an encrypted profile. It checks that the third receives nothing, reconnects, stops sharing, revokes one identity with its revocation certificate and deletes the others. Their deletion leaves tombstones (hashes of the IDs), as any deletion does, and each run leaves one revocation record (a hash and a signature) until the data is deleted after the event.

4. Run the load test on a staging host like the production one (it needs a `dev-auth` build, so never against production):

   ```sh
   pnpm load-test --clients 4000 --duration 300   # local release build
   pnpm load-test --url http://staging:8080 --origin https://staging.example.org --clients 4000
   ```

   It passes when at least 99 % of envelopes arrive, the 95th percentile latency stays under 500 ms and nothing is rejected. A baseline on a development laptop: 2,000 clients in groups of 6, one update per second each, 100 % delivered, p95 7 ms, 303 MB resident, about 25 % of one core.

5. Make a backup and restore it into a scratch database once ("Backup and restore" below), so that the procedure is known to work.
6. Check from two networks that rate limits see real client addresses (`deploy/README.md`, "Before going live").

## Every day of the event

- **Health:** `docker compose ps` on the relay host shows `relay` as `healthy`. The health check asks `/ready`, which fails when the relay does not answer or cannot reach the database.
- **From outside:** `curl -s https://map.example.org/api/ready` answers `{"status":"ready"}`.
- **Status line:** the relay logs totals once a minute (JSON, one object per line):

  ```sh
  docker compose logs --since 10m relay | grep '"message":"status"'
  ```

  `connections`, `online`, `identities`, `friendships`, `location_keys`, `profiles`, `held_positions`, `open_invitations`, `revoked` and `pending_writes` are counts only. `location_keys` is about one or two per identity that used the app in the last 13 hours; zero while people are connected means that no device could upload its key. `profiles` counts encrypted display names, one per friend of each person who set one; it starts at zero after a restart and fills again as people open the app. `revoked` counts identities revoked since the data was last deleted, the smoke test's included. `pending_writes` above zero for more than a minute means the database is not taking writes.

- **Resources:** `docker stats` on both hosts; `df -h` for the PostgreSQL volume and the logs (Docker keeps at most 5 × 10 MB per container).
- **Smoke test** once a day, and after every deployment or restart.

## Incidents

| What you see                                            | What it means                                                                                                                                                                                                                                                                                | What to do                                                                                                                                                                                                                                                  |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `relay` unhealthy, `/ready` 503, `pending_writes` grows | The database is down or unreachable. The relay keeps working from memory and retries writes.                                                                                                                                                                                                 | `docker compose ps postgres`, `docker compose logs postgres`; restart it with `docker compose restart postgres`. Do not restart the relay while writes are pending: changes since the outage would be lost.                                                 |
| `/api/…` 502 from the web host                          | The relay or the relay host's Caddy is down, or the web host's address changed.                                                                                                                                                                                                              | `docker compose ps` and `logs` on the relay host; check `WEB_PROXY_IPS` against the web host's current addresses.                                                                                                                                           |
| Many people report "Too many attempts"                  | Rate limits per client address; a shared NAT (event network, mobile carrier) puts many people behind one address.                                                                                                                                                                            | Check that the relay sees real addresses (`docker compose logs relay`: the start line says which header it uses). The limits are in `apps/server/src/config.rs`; changing them needs a new build.                                                           |
| Memory of the relay keeps growing                       | More connections or held positions than expected, or a leak.                                                                                                                                                                                                                                 | Compare `connections` and `held_positions` in the status line with `docker stats`. A restart frees memory and costs every friend's held positions; do it when `pending_writes` is 0.                                                                        |
| Friends do not see each other                           | Positions are encrypted on the phones; the relay only passes them on. Usual causes: relay and web app of different versions; a phone's clock is wrong by more than a few seconds (its messages are refused as too old or from the future); the two have not both compared the safety number. | Run the smoke test: it sends an encrypted message between two synthetic friends. On the phone: Friends → Your identity shows what was sent, received and refused since the app was opened, with the reason.                                                 |
| Someone lost their phone and asks for help              | The identity on it can be revoked only with the revocation code its owner saved; the server has no other proof of who owns an identity.                                                                                                                                                      | Point them to the app on any device: Friends → "Lost a phone? Revoke its identity". Without the code neither they nor you can revoke it; their friends remove them from their lists. Do not delete rows by hand: that would let the ID be registered again. |
| A bad deployment                                        | A commit on `main` broke something its checks did not catch, or its image did not become healthy on a host (there is no automatic rollback).                                                                                                                                                 | Roll back ("Rollback" below).                                                                                                                                                                                                                               |
| Certificates                                            | Caddy renews them by itself.                                                                                                                                                                                                                                                                 | `docker compose logs caddy` (relay host) or `web` (web host); ports 80 and 443 must stay open.                                                                                                                                                              |

**Restarting the relay** (`docker compose restart relay`) is safe when `pending_writes` is 0: it closes every WebSocket cleanly, writes what is left (up to 10 s) and stops. Apps reconnect with backoff (1 s, 2 s, 4 s, … up to 30 s) and sign in again. Friends' last known positions are gone until the next update; that is by design (SPEC.md §13).

## Backup and restore

Backups hold identities and friendships only, never positions (there are none in the database). They are personal data: keep them on the relay host or encrypted, and delete them after the event.

```sh
# Backup (the relay can keep running)
docker compose exec -T postgres pg_dump -U event_map -Fc event_map > event-map-$(date +%F-%H%M).dump

# Restore: stop the relay first, or it writes its memory back over the restored data
docker compose stop relay
docker compose exec -T postgres pg_restore -U event_map -d event_map --clean --if-exists < event-map-….dump
docker compose start relay
```

Restoring brings back the identities and friendships of the backup. Changes since then (new friends, deletions, changed permissions) are lost; people who deleted their identity since would reappear, so restore only to recover from a lost database.

## Rollback

**At 40C3** (`deploy/README.md`, "40C3: `main` is production"): revert the bad commit on `main`. The revert goes out like any commit, 5–10 minutes after it is pushed, once its checks pass; while they run, the bad commit stays live. To stop deploying at once, or to get back faster, ask whoever runs the hosts: they can pause the deployment and pin an older commit by hand.

**Elsewhere**, go back to the release before, on both hosts: check out its tag, set `IMAGE_TAG` in `.env` to its version and deploy it. The GitHub releases list them, newest first, with what each one changed.

```sh
git checkout v1.2.2
# .env: IMAGE_TAG=1.2.2
docker compose pull && docker compose up -d
```

Migrations only go forward, and neither a revert nor an older release undoes one. If the bad version added a migration, the older relay refuses to start against the newer schema. Start it with `RUN_MIGRATIONS: "false"` in the relay's `environment` in `deploy/relay/compose.yaml` (a line in `.env` does not reach the container) only if the migration's notes say the older code works with it, otherwise restore the last backup made before the deployment. At 40C3 that change goes into the revert commit itself, since the hosts take `compose.yaml` from the commit.

Migration 0004 (`location_keys`, with the end-to-end encrypted positions): the older relay works with the table in place, so `RUN_MIGRATIONS=false` is enough. Roll the web app back with it: the older relay does not take the newer app's messages.

Migration 0005 (`revoked_identities`, with revocation): the older relay ignores the table, so `RUN_MIGRATIONS=false` is enough. While it runs, nobody can revoke an identity and friends get no notices. It refuses every ID that the newer relay deleted or revoked, also from its owner, because the hash in a newer tombstone covers both keys; the one exception is an identity deleted before that version and revoked after it, which the older relay takes back with its own signing key. Go forward again as soon as you can.

## After the event

The steps of SPEC.md §19, "Event shutdown":

- **Step 1, announce** the shutdown (event channels; the app has no messaging).
- **Step 2, stop new invitations:** set `INVITATIONS_CLOSED=true` in the relay's `.env` and run `docker compose up -d relay`. Creating or redeeming an invitation then fails with "Adding friends has ended for this event"; existing friends keep working.
- **Steps 3 and 4, stop sharing and tell connected clients:** `docker compose stop relay`. It closes every WebSocket cleanly; apps show that they are reconnecting, and keep trying with backoff (at most every 30 s).
- **Step 5, disable the event:** `docker compose down` on the web host, or replace the app with a static notice.
- **Step 6, delete the data:** with the relay stopped, `docker compose run --rm relay delete-all-data --yes` (identities, friendships, tombstones, revocations).
- **Step 7, delete backups** made before that.
- **Step 8, decommission** both hosts, and the DNS names.
- **Step 9, keep the source repository** public.
