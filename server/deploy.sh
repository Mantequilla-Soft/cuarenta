#!/usr/bin/env bash
# Copies the committed server code to /srv/code/cuarenta and restarts it under PM2.
#   server/deploy.sh
# Leaves .env, data/ and the lockfile on the server alone. Files deleted from the repo
# stay on the server until removed by hand.
set -euo pipefail

DEST=${DEPLOY_DIR:-/srv/code/cuarenta}
NODE_BIN=${NODE_BIN:-$HOME/.nvm/versions/node/v24.24.0/bin}
URL=${HEALTH_URL:-https://menosoft.xyz/cuarenta/health}
cd "$(dirname "$0")/.."

[ -f "$DEST/server/.env" ] || { echo "No $DEST/server/.env: is this the server?" >&2; exit 1; }
if [ -n "$(git status --porcelain -- server src/game)" ]; then
  echo "Note: uncommitted changes are NOT deployed."
fi

echo "Deploying $(git log -1 --format='%h %s')"
git archive HEAD server/src server/tools server/package.json server/README.md \
  server/ecosystem.config.js src/game | tar x -C "$DEST" --exclude=__tests__

# Install only when the dependencies changed since the last successful install.
cd "$DEST/server"
if ! cmp -s package.json node_modules/.installed-package.json; then
  PATH="$NODE_BIN:$PATH" npm install --no-audit --no-fund
  cp package.json node_modules/.installed-package.json
fi

pm2 restart cuarenta
for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  if curl -fsS -m5 "$URL"; then echo; echo "Deployed."; exit 0; fi
done
echo "Health check failed: see 'pm2 logs cuarenta'" >&2
exit 1
