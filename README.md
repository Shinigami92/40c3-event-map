# Event Map (working title)

A privacy-focused social 3D map for 40C3: explore the venue, see the schedule on the map, and share your location end-to-end encrypted with friends only. See [SPEC.md](SPEC.md).

Status: early development. The venue viewer runs against a **39C3 development fixture** until 40C3 venue data is available (see [docs/VENUE-DATA.md](docs/VENUE-DATA.md)).

## Layout

```text
apps/web/                Nuxt 4 PWA (client-only)
apps/server/             Rust / Axum backend
packages/venue-model/    Generic venue model, validation, coordinate conventions, event config
packages/c3nav-adapter/  c3nav fetcher and converter → venue model
packages/venue-scene/    Three.js scene built from the venue model (levels, picking, highlighting)
packages/schedule/       Schedule (frab JSON) normalization, room → location mapping, now/next queries
packages/positioning/    Position providers (manual placement for now)
packages/routing/        On-device routing: navigation grid from the venue model, A*, route steps
events/<id>/event.json   Event configuration (39c3 = development fixture, 40c3 = target)
```

## Requirements

- Node.js ≥ 24 (uses native TypeScript type stripping) and pnpm
- Rust stable
- Docker (later, for PostgreSQL)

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
cargo run -p event-map-server   # backend on 127.0.0.1:8080 (GET /health)
```

## Web app URL parameters

- `?now=2025-12-28T14:00:00%2B01:00` sets the simulated clock. Without it, the clock is live during the event and otherwise starts on day 2 at 14:00. The clock button in the header changes it.
- `?location=<id, slug or Hub UUID>` selects a location and switches to its floor, for example `?location=sos-e`.
- `?event=<schedule event GUID>` opens an event and shows its location.

## Checks

```sh
pnpm format:check && pnpm typecheck && pnpm test
cargo fmt --all -- --check && cargo clippy --all-targets -- -D warnings && cargo test
```

## Data licensing

The c3nav map data and schedule content have no stated license. Downloaded and generated data lives only in gitignored paths (`.cache/`, `apps/web/public/generated/`) and must never be committed or deployed publicly without permission. Building the web app currently copies `public/generated/` into the build output, so do not deploy a local build.
