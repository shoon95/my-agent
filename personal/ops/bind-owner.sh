#!/usr/bin/env bash
# Bind Moa once, to the unique first-account admin of this private installation.
set -euo pipefail
umask 077
cd "$HOME/.local/share/rakazo-core"
target="$HOME/.local/share/rakazo-personal/rakazo-owner"
if [ -s "$target" ]; then exit 0; fi
id=$(docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U rakazo -d rakazo -Atc 'SELECT "id" FROM "user" WHERE "serverAdmin" = true LIMIT 2;')
if [ -z "$id" ]; then exit 75; fi
if [[ ! "$id" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]]; then
  echo "Expected a single setup account" >&2
  exit 65
fi
# 완성된 식별자를 한 번에 공개하고, 이미 실행 중인 비서도 같은 소유자로 초기화한다.
pending=$(mktemp "$target.XXXXXXXX")
trap 'unlink "$pending"' EXIT
printf '%s\n' "$id" > "$pending"
ln "$pending" "$target"
systemctl --user try-restart personal-agent.service
