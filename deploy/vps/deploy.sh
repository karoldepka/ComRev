#!/usr/bin/env bash
# Deploy the Rust backend to a Linux VPS over SSH: prepare the host, upload the sources and
# DB passwords, build the image ON the server (native arch, e.g. Oracle's ARM), start the stack.
#
# Usage: VPS_HOST=ubuntu@203.0.113.7 deploy/vps/deploy.sh
#   DOMAIN   defaults to <ip-with-dashes>.sslip.io (free HTTPS, no account) when VPS_HOST is an IP.
#   SSH_KEY  optional private key path.
#   OWNER_EMAIL  optional: this person owns every table that has no owner yet (so access can be restricted).
#   TEST_DOMAIN  the tests' own backend and database (backend_test, postgres_test); defaults to test.<DOMAIN>.
#   SERVICES     optional: only these compose services, e.g. "backend_test postgres_test" (a backend tried on the
#                tests' backend before the real one gets it).
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
host="${VPS_HOST:?set VPS_HOST, e.g. ubuntu@203.0.113.7}"
# DATABASES_SECRETS_TOML: the DB passwords from elsewhere, e.g. the main checkout when deploying from a git worktree.
secrets_file="${DATABASES_SECRETS_TOML:-$repo_root/backend_rs/databases.secrets.toml}"
remote_dir=/opt/structable
ssh_options=(-o StrictHostKeyChecking=accept-new ${SSH_KEY:+-i "$SSH_KEY"})

address="${host#*@}"
if [[ -z "${DOMAIN:-}" ]]; then
  [[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "set DOMAIN (VPS_HOST is not an IPv4)" >&2; exit 1; }
  DOMAIN="${address//./-}.sslip.io"
fi
TEST_DOMAIN="${TEST_DOMAIN:-test.$DOMAIN}"
[[ -f "$secrets_file" ]] || { echo "missing $secrets_file" >&2; exit 1; }

remote() { ssh "${ssh_options[@]}" "$host" "$@"; }

# Per-phase timing: `phase "name"` ends the previous phase (printing its duration) and starts the next.
deploy_start=$SECONDS phase_start=$SECONDS phase_name=""
phase() {
  [[ -n "$phase_name" ]] && echo "  ✓ $phase_name: $((SECONDS - phase_start))s"
  phase_name="$1" phase_start=$SECONDS
  [[ -n "$1" ]] && echo "→ $1"
  return 0
}
finish() {
  local status=$?
  if (( status != 0 )) && [[ -n "$phase_name" ]]; then
    echo "  ✗ $phase_name: failed after $((SECONDS - phase_start))s" >&2
    phase_name=""
  fi
  phase ""
  echo "⏱ total: $((SECONDS - deploy_start))s"
}
trap finish EXIT

phase "host setup on $host"
remote 'bash -s' < "$repo_root/deploy/vps/setup-host.sh"

phase "uploading sources"
tar -C "$repo_root" --exclude='*/target' -czf - \
    proto structable_logger sync_model deploy \
    backend_rs/Cargo.toml backend_rs/Cargo.lock backend_rs/build.rs backend_rs/src backend_rs/databases.toml \
  | remote "rm -rf $remote_dir/src.new && mkdir -p $remote_dir/src.new && tar -xzf - -C $remote_dir/src.new \
            && rm -rf $remote_dir/src && mv $remote_dir/src.new $remote_dir/src"
remote "umask 077 && cat > $remote_dir/databases.secrets.toml" < "$secrets_file"
# The tests' database password: made once on the server, never sent anywhere (their Postgres keeps the one it
# started with). The compose file reads it, and the domains, from .env, so its commands work by hand too.
remote "umask 077 && cd $remote_dir && { [ -s test-db.password ] || openssl rand -hex 24 > test-db.password; } \
  && printf 'DOMAIN=%s\nTEST_DOMAIN=%s\nTEST_DB_PASSWORD=%s\n' '$DOMAIN' '$TEST_DOMAIN' \"\$(cat test-db.password)\" > src/deploy/vps/.env"

# Same CPU architecture as this machine (e.g. Oracle's x86 E2.1.Micro, too small to compile Rust):
# build here and stream the image. Otherwise (e.g. Oracle's ARM A1) build natively on the server,
# since emulated cross-builds of Rust are very slow.
docker_arch() { case "$1" in x86_64|amd64) echo amd64 ;; aarch64|arm64) echo arm64 ;; *) echo "$1" ;; esac; }
server_arch="$(docker_arch "$(remote uname -m)")"
# Empty when Docker isn't running here (`docker version` then fails, printing nothing usable).
local_arch="$(docker_arch "$(docker version --format '{{.Server.Arch}}' 2>/dev/null)")"
if [[ -z "$local_arch" ]]; then
  echo "  Docker isn't running on this machine: building on the server (slow on a small VM; start Docker to build here)" >&2
fi
binary_source=build
if [[ "$server_arch" == "$local_arch" ]]; then
  phase "building the backend locally ($local_arch)"
  docker build --platform "linux/$local_arch" -f "$repo_root/deploy/backend.Dockerfile" -t structable-backend:built-here "$repo_root"
  # Only the binary goes over the network (~5 MB compressed, not the ~150 MB image): the server builds the
  # runtime image around it, from its cached base layers. A dropped connection is retried.
  phase "uploading the backend binary"
  binary_file="$(mktemp)"
  container="$(docker create structable-backend:built-here)"
  docker cp "$container:/app/backend_rs" "$binary_file" >/dev/null
  docker rm "$container" >/dev/null
  xz -9 -T0 -f "$binary_file"
  echo "  $(( $(wc -c < "$binary_file.xz") / 1024 )) KB compressed"
  uploaded=""
  for attempt in 1 2 3 4 5; do
    if remote "mkdir -p $remote_dir/src/backend_rs/prebuilt && xz -d > $remote_dir/src/backend_rs/prebuilt/backend_rs" < "$binary_file.xz"; then
      uploaded=1
      break
    fi
    echo "  upload attempt $attempt failed; retrying in $((attempt * 5))s" >&2
    sleep $((attempt * 5))
  done
  rm -f "$binary_file.xz"
  [[ -n "$uploaded" ]] || { echo "could not upload the backend binary" >&2; exit 1; }
  binary_source=prebuilt
else
  echo "  server is $server_arch, this machine ${local_arch:-unknown}: building on the server (first build: several minutes)"
fi

phase "starting containers"
# `sg docker` picks up the docker group on the very first run, before a re-login.
remote "cd $remote_dir/src/deploy/vps && sg docker -c '
  export DOMAIN=$DOMAIN
  export OWNER_EMAIL=${OWNER_EMAIL:-}
  export DATABASES_SECRETS_TOML_CONTENT=\"\$(cat $remote_dir/databases.secrets.toml)\"
  export BINARY_SOURCE=$binary_source
  docker compose run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/tmp/caddy-validate.log 2>&1 \
    || { tail -5 /tmp/caddy-validate.log >&2; echo Caddyfile invalid: nothing restarted >&2; exit 1; }
  docker compose up -d --build --remove-orphans ${SERVICES:-} && docker image prune -f >/dev/null
  docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true'"

# Startup replays pending ops before serving (~1 s per op from a far region), so allow a long wait.
health_wait_min="${HEALTH_WAIT_MIN:-60}"
# Waits until https://<domain>/health answers; false after the wait.
healthy() {
  for _ in $(seq $((health_wait_min * 12))); do
    curl -fsS --max-time 5 "https://$1/health" >/dev/null 2>&1 && return 0
    sleep 5
  done
  return 1
}
# Which backends this deploy started: both, unless SERVICES names only some.
started() { [[ -z "${SERVICES:-}" || " $SERVICES " == *" $1 "* ]]; }
for target in backend backend_test; do
  started "$target" || continue
  domain=$DOMAIN
  [[ "$target" == backend_test ]] && domain=$TEST_DOMAIN
  phase "waiting for https://$domain/health (up to ${health_wait_min} min)"
  if ! healthy "$domain"; then
    echo "$target not healthy after ${health_wait_min} min; check: ssh $host 'cd $remote_dir/src/deploy/vps && docker compose logs --tail 100 $target'" >&2
    exit 1
  fi
done
echo "Backend URL (NEXT_PUBLIC_API_URL and NEXT_PUBLIC_GRPC_URL): https://$DOMAIN"
echo "The tests' backend (structable/e2e/harness.mjs, E2E_BACKEND): https://$TEST_DOMAIN"
echo "Logs: ssh $host 'cd $remote_dir/src/deploy/vps && docker compose logs -f backend'"
exit 0
