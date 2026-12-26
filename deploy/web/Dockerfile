# syntax=docker/dockerfile:1
# The static app (docs/CRYPTOGRAPHY.md, "Code delivery"), served by Caddy with the security
# headers the build wrote. Build from the repository root:
#
#   docker build -f deploy/web/Dockerfile -t event-map-web .

FROM node:26-alpine@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3 AS build
WORKDIR /app
RUN npm install --global pnpm@12.29.0
COPY . .
RUN pnpm install --frozen-lockfile
# The 40C3 map, fetched while building: hall outlines from OpenStreetMap (ODbL) and what c3nav
# shows its guests, which the c3nav team allowed (docs/VENUE-DATA.md, "Permission"). The app
# shows both attributions. And the talk schedule, from the public feed venue:fetch downloads too
# (deploy/README.md, "What the images contain"). Nothing else from public/generated goes in: no
# hall drawings (.dockerignore).
# A room whose reviewed place is gone from c3nav's map must not block a deployment
# (--allow-unknown-locations); a missing schedule does, so the last version with one stays live.
# The commit is named so that every commit fetches again, an empty one too: without it the
# layer cache would keep an old map and schedule.
ARG SOURCE_COMMIT=unknown
RUN echo "map and schedule for commit $SOURCE_COMMIT" \
  && pnpm venue:fetch --event 40c3 && pnpm venue:build --event 40c3 \
  && pnpm schedule:build --event 40c3 --allow-unknown-locations
ENV NUXT_PUBLIC_EVENT_ID=40c3
# No simulator: EVENT_MAP_SIMULATOR stays unset. The release check fails the build if
# development code got in anyway.
RUN pnpm --filter @event-map/web build \
  && node scripts/check-release.ts --web apps/web/.output/public \
  && node scripts/caddy-headers.ts apps/web/.output/security-headers.json > /security-headers.caddy

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
COPY deploy/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /security-headers.caddy /etc/caddy/security-headers.caddy
COPY --from=build /app/apps/web/.output/public /srv
