#!/usr/bin/env bash
# Deploys the Structable frontend to Fly.io. Needs flyctl, logged in (`fly auth login`).
#
#   API_URL=https://api.example.com GRPC_URL=https://api.example.com deploy/fly/deploy-frontend.sh
#
# API_URL / GRPC_URL: the backend's REST and gRPC-Web addresses (compiled into the browser bundle).
# FLY_APP (default structable-app) picks the Fly app; it is created on first deploy.
set -euo pipefail
cd "$(dirname "$0")/../.."

: "${API_URL:?set API_URL to the backend REST address}"
: "${GRPC_URL:?set GRPC_URL to the backend gRPC-Web address}"
FLY_APP="${FLY_APP:-structable-app}"

timed() {
  local start=$SECONDS
  "$@"
  echo "✓ $1 $2 took $((SECONDS - start))s"
}

if ! fly status --app "$FLY_APP" >/dev/null 2>&1; then
  timed fly apps create "$FLY_APP"
fi

GIT_COMMITS="$(node -e "import('./structable/lib/gitInfo.mjs').then(m => console.log(JSON.stringify(m.readRecentCommits())))" 2>/dev/null || echo '[]')"
GIT_BRANCH="$(git branch --show-current 2>/dev/null || true)"

timed fly deploy . \
  --app "$FLY_APP" \
  --config deploy/fly/frontend.fly.toml \
  --dockerfile deploy/frontend.Dockerfile \
  --ignorefile deploy/frontend.Dockerfile.dockerignore \
  --build-arg "NEXT_PUBLIC_API_URL=$API_URL" \
  --build-arg "NEXT_PUBLIC_GRPC_URL=$GRPC_URL" \
  --build-arg "NEXT_PUBLIC_GIT_COMMITS=$GIT_COMMITS" \
  --build-arg "NEXT_PUBLIC_GIT_BRANCH=$GIT_BRANCH"

echo "✓ https://$FLY_APP.fly.dev"
