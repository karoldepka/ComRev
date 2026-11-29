#!/usr/bin/env bash
# Deploy the Rust backend to a Linux VPS over SSH: prepare the host, upload the sources and
# DB passwords, build the image ON the server (native arch, e.g. Oracle's ARM), start the stack.
#
# Usage: VPS_HOST=ubuntu@203.0.113.7 deploy/vps/deploy.sh
#   DOMAIN   defaults to <ip-with-dashes>.sslip.io (free HTTPS, no account) when VPS_HOST is an IP.
#   SSH_KEY  optional private key path.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
host="${VPS_HOST:?set VPS_HOST, e.g. ubuntu@203.0.113.7}"
secrets_file="$repo_root/backend_rs/databases.secrets.toml"
remote_dir=/opt/structable
ssh_options=(-o StrictHostKeyChecking=accept-new ${SSH_KEY:+-i "$SSH_KEY"})

address="${host#*@}"
if [[ -z "${DOMAIN:-}" ]]; then
  [[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "set DOMAIN (VPS_HOST is not an IPv4)" >&2; exit 1; }
  DOMAIN="${address//./-}.sslip.io"
fi
[[ -f "$secrets_file" ]] || { echo "missing $secrets_file" >&2; exit 1; }

remote() { ssh "${ssh_options[@]}" "$host" "$@"; }

echo "→ host setup on $host"
remote 'bash -s' < "$repo_root/deploy/vps/setup-host.sh"

echo "→ uploading sources"
tar -C "$repo_root" --exclude='*/target' -czf - \
    proto structable_logger sync_core deploy \
    backend_rs/Cargo.toml backend_rs/Cargo.lock backend_rs/build.rs backend_rs/src backend_rs/databases.toml \
  | remote "rm -rf $remote_dir/src.new && mkdir -p $remote_dir/src.new && tar -xzf - -C $remote_dir/src.new \
            && rm -rf $remote_dir/src && mv $remote_dir/src.new $remote_dir/src"
remote "umask 077 && cat > $remote_dir/databases.secrets.toml" < "$secrets_file"

# Same CPU architecture as this machine (e.g. Oracle's x86 E2.1.Micro, too small to compile Rust):
# build here and stream the image. Otherwise (e.g. Oracle's ARM A1) build natively on the server,
# since emulated cross-builds of Rust are very slow.
docker_arch() { case "$1" in x86_64|amd64) echo amd64 ;; aarch64|arm64) echo arm64 ;; *) echo "$1" ;; esac; }
server_arch="$(docker_arch "$(remote uname -m)")"
local_arch="$(docker_arch "$(docker version --format '{{.Server.Arch}}' 2>/dev/null || uname -m)")"
if [[ "$server_arch" == "$local_arch" ]]; then
  echo "→ building image locally ($local_arch) and streaming it to the server"
  docker build --platform "linux/$local_arch" -f "$repo_root/deploy/backend.Dockerfile" -t structable-backend:latest "$repo_root"
  docker save structable-backend:latest | gzip -1 | remote "gunzip | sg docker -c 'docker load'"
  build_flag="--no-build"
else
  echo "→ server is $server_arch, this machine $local_arch: building on the server (first build: several minutes)"
  build_flag="--build"
fi

echo "→ starting"
# `sg docker` picks up the docker group on the very first run, before a re-login.
remote "cd $remote_dir/src/deploy/vps && sg docker -c '
  export DOMAIN=$DOMAIN
  export DATABASES_SECRETS_TOML_CONTENT=\"\$(cat $remote_dir/databases.secrets.toml)\"
  docker compose up -d $build_flag --remove-orphans && docker image prune -f >/dev/null'"

echo "→ waiting for https://$DOMAIN/health (startup replays pending ops; can take minutes)"
for _ in $(seq 180); do
  if curl -fsS --max-time 5 "https://$DOMAIN/health" >/dev/null 2>&1; then
    echo "Backend URL (NEXT_PUBLIC_API_URL and NEXT_PUBLIC_GRPC_URL): https://$DOMAIN"
    echo "Logs: ssh $host 'cd $remote_dir/src/deploy/vps && docker compose logs -f backend'"
    exit 0
  fi
  sleep 5
done
echo "backend not healthy after 15 min; check: ssh $host 'cd $remote_dir/src/deploy/vps && docker compose logs --tail 100 backend'" >&2
exit 1
