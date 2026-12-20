# Rust backend (REST :3001 + gRPC/gRPC-Web :3002). Build context = repo root:
#   docker build -f deploy/backend.Dockerfile .
# With --build-arg BINARY_SOURCE=prebuilt it skips compiling and takes backend_rs/prebuilt/backend_rs, built
# elsewhere (deploy/vps/deploy.sh builds it on the deploying machine: a small VM compiles Rust very slowly).
ARG BINARY_SOURCE=build

FROM rust:1.95-bookworm AS build
WORKDIR /src
COPY proto proto
COPY structable_logger structable_logger
COPY sync_model sync_model
COPY backend_rs/Cargo.toml backend_rs/Cargo.lock backend_rs/build.rs backend_rs/
COPY backend_rs/src backend_rs/src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/backend_rs/target \
    cd backend_rs && cargo build --release --locked && cp target/release/backend_rs /usr/local/bin/backend_rs

FROM scratch AS prebuilt
COPY backend_rs/prebuilt/backend_rs /usr/local/bin/backend_rs

# Only the chosen stage is built (BuildKit skips the other).
FROM ${BINARY_SOURCE} AS binary

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libssl3 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --home /app backend
WORKDIR /app
COPY --from=binary --chmod=755 /usr/local/bin/backend_rs /app/backend_rs
# Connection topology (non-secret). Passwords arrive at runtime via DATABASES_SECRETS_TOML_CONTENT.
COPY backend_rs/databases.toml /app/databases.toml
USER backend
ENV DATABASES_TOML=/app/databases.toml \
    DATABASES_SECRETS_TOML=/tmp/databases.secrets.toml \
    LISTEN_ADDR=0.0.0.0:3001 \
    GRPC_ADDR=0.0.0.0:3002
EXPOSE 3001 3002
CMD ["sh", "-c", "printf '%s' \"$DATABASES_SECRETS_TOML_CONTENT\" > \"$DATABASES_SECRETS_TOML\" && exec /app/backend_rs"]
