# Rust backend (REST :3001 + gRPC/gRPC-Web :3002). Build context = repo root:
#   docker build -f deploy/aws/backend.Dockerfile .
FROM rust:1.95-bookworm AS build
WORKDIR /src
COPY proto proto
COPY structable_logger structable_logger
COPY sync_core sync_core
COPY backend_rs/Cargo.toml backend_rs/Cargo.lock backend_rs/build.rs backend_rs/
COPY backend_rs/src backend_rs/src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/backend_rs/target \
    cd backend_rs && cargo build --release --locked && cp target/release/backend_rs /usr/local/bin/backend_rs

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libssl3 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --home /app backend
WORKDIR /app
COPY --from=build /usr/local/bin/backend_rs /app/backend_rs
# Connection topology (non-secret). Passwords arrive at runtime via DATABASES_SECRETS_TOML_CONTENT.
COPY backend_rs/databases.toml /app/databases.toml
USER backend
ENV DATABASES_TOML=/app/databases.toml \
    DATABASES_SECRETS_TOML=/tmp/databases.secrets.toml \
    LISTEN_ADDR=0.0.0.0:3001 \
    GRPC_ADDR=0.0.0.0:3002
EXPOSE 3001 3002
CMD ["sh", "-c", "printf '%s' \"$DATABASES_SECRETS_TOML_CONTENT\" > \"$DATABASES_SECRETS_TOML\" && exec /app/backend_rs"]
