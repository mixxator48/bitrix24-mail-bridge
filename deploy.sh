#!/bin/sh
set -eu
cd "$(dirname "$0")"
test -s .env || { echo 'Configure .env from .env.example first' >&2; exit 1; }
chmod 600 .env
docker compose config --quiet
docker compose build bridge
docker compose run --rm --no-deps bridge node preflight.mjs
docker compose up -d --wait --wait-timeout 100 bridge
docker compose exec -T bridge node admin.mjs status
