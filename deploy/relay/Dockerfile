# syntax=docker/dockerfile:1
# The relay server, without dev-auth. Build from the repository root:
#
#   docker build -f deploy/relay/Dockerfile -t event-map-relay .

FROM rust:1-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY apps/server apps/server
RUN cargo build --release --locked -p event-map-server

# The release check reads the binary; the final image is built from this stage, so it
# cannot be skipped.
FROM node:26-alpine@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3 AS check
COPY scripts/check-release.ts /check/check-release.ts
COPY --from=build /app/target/release/event-map-server /check/event-map-server
RUN node /check/check-release.ts --server /check/event-map-server

FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
COPY --from=check /check/event-map-server /usr/local/bin/event-map-server
ENV BIND_ADDR=0.0.0.0:8080
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/event-map-server"]
