#!/bin/sh

set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ENV_FILE="$ROOT_DIR/.env"
WEB_DIR="$ROOT_DIR/clients/web"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing $ENV_FILE. Create it with: cp .env.example .env" >&2
  exit 1
fi

set -a
. "$ENV_FILE"
set +a

cd "$ROOT_DIR"

# The Go binary embeds web/dist, so rebuild it first; otherwise the server
# fails to compile from a clean checkout or silently serves a stale UI.
# Dependencies are reinstalled only when package-lock.json changed since the
# last install.
if [ ! -f "$WEB_DIR/node_modules/.package-lock.json" ] || [ "$WEB_DIR/package-lock.json" -nt "$WEB_DIR/node_modules/.package-lock.json" ]; then
  echo "Installing web dependencies…"
  npm ci --prefix "$WEB_DIR"
fi
echo "Building web client…"
npm --prefix "$WEB_DIR" run build

# The SQLite store creates the database's parent directory on startup.
exec go run ./cmd/castdock
