#!/usr/bin/env bash
# Bind Moa once, to the unique first-account admin of this private installation.
set -euo pipefail
umask 077
cd "$HOME/.local/share/rakazo-core"
target="$HOME/.local/share/rakazo-personal/rakazo-owner"
if [ -s "$target" ]; then exit 0; fi
id=$(docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U rakazo -d rakazo -Atc 'SELECT "id" FROM "user" WHERE "serverAdmin" = true LIMIT 2;')
if [ -z "$id" ]; then exit 75; fi
if [[ ! "$id" =~ ^[0-9a-fA-F-]{36}$ ]]; then
  echo "Expected a single setup account" >&2
  exit 65
fi
set -C
printf '%s\n' "$id" > "$target"
