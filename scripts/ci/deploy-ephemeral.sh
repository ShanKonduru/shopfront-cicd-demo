#!/usr/bin/env bash
# Deploy the release bundle to an isolated, disposable environment on this runner:
# verify the digest, unpack, start the app with a brand-new database, wait for /health.
#
# usage: deploy-ephemeral.sh <bundle-dir> <environment-name> [port]
# writes: BASE_URL and DEPLOY_ENV_ID to $GITHUB_ENV (when present) and deploy.json to ./reports
set -euo pipefail

BUNDLE_DIR=${1:?bundle dir}
ENV_NAME=${2:?environment name}
PORT=${3:-3100}
WORK_ROOT=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
ENV_ID="${ENV_NAME}-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}-${GITHUB_JOB:-job}"
TARGET="$WORK_ROOT/env/$ENV_ID"

ARTIFACT=$(node -p "require(require('path').resolve(process.argv[1], 'build-info.json')).artifact" "$BUNDLE_DIR")
EXPECTED=$(node -p "require(require('path').resolve(process.argv[1], 'build-info.json')).sha256" "$BUNDLE_DIR")
ACTUAL=$(sha256sum "$BUNDLE_DIR/$ARTIFACT" | cut -d' ' -f1)
if [[ "$EXPECTED" != "$ACTUAL" ]]; then
  echo "::error::Digest mismatch for $ARTIFACT (expected $EXPECTED, got $ACTUAL). Refusing to deploy."
  exit 1
fi
echo "Digest verified: sha256:$ACTUAL"

rm -rf "$TARGET" && mkdir -p "$TARGET"
tar -xzf "$BUNDLE_DIR/$ARTIFACT" -C "$TARGET"

(cd "$TARGET" && PORT=$PORT DB_PATH="$TARGET/app.db" APP_ENV="$ENV_NAME" nohup node api/src/main.js </dev/null >"$TARGET/app.log" 2>&1 &)

BASE_URL="http://127.0.0.1:$PORT"
for _ in $(seq 1 30); do
  if curl -fsS "$BASE_URL/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
HEALTH=$(curl -fsS "$BASE_URL/health") || { echo "::error::Environment $ENV_ID did not become healthy"; cat "$TARGET/app.log"; exit 1; }
echo "Environment $ENV_ID is up at $BASE_URL -> $HEALTH"

mkdir -p reports
cat > reports/deploy.json <<JSON
{ "environmentId": "$ENV_ID", "environment": "$ENV_NAME", "baseUrl": "$BASE_URL",
  "artifact": "$ARTIFACT", "sha256": "$ACTUAL", "health": $HEALTH }
JSON

if [[ -n "${GITHUB_ENV:-}" ]]; then
  echo "BASE_URL=$BASE_URL" >> "$GITHUB_ENV"
  echo "DEPLOY_ENV_ID=$ENV_ID" >> "$GITHUB_ENV"
fi
