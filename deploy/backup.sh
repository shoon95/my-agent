#!/usr/bin/env bash
# 두뇌 서버 SQLite DB를 일관된 상태로 복사해 백업 폴더에 둔다.
# 서버를 멈추지 않고 VACUUM INTO로 복사하고, 복사본을 PRAGMA integrity_check로 검사한다.
# 실패하면 0이 아닌 값으로 끝난다(cron이 알 수 있게).
set -euo pipefail
# 백업에는 비밀번호·세션 해시, 대화, 기억이 들어 있다. 만드는 파일은 0600, 폴더는 0700으로 둔다.
umask 077

usage() {
  cat <<'EOF'
사용법: deploy/backup.sh <백업 폴더>

  두뇌 서버 DB(/data/agent.db)를 <백업 폴더>/agent-YYYYmmdd-HHMMSS.db로 복사한다.
  최근 KEEP개(기본 7)만 남기고 오래된 백업은 지운다.

환경변수:
  KEEP                남길 백업 수 (기본 7)
  MY_AGENT_ENV_FILE   compose가 읽을 서버 env 파일 (기본 deploy/server.env)
EOF
}

if [[ $# -ne 1 || $1 == -h || $1 == --help ]]; then
  usage
  [[ $# -eq 1 ]] && exit 0
  exit 2
fi

backup_dir=$1
keep=${KEEP:-7}
if ! [[ $keep =~ ^[1-9][0-9]*$ ]]; then
  echo "KEEP은 1 이상의 정수여야 해요: $keep" >&2
  exit 2
fi

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
compose=(docker compose -f "$here/compose.yml")
service=server
db=/data/agent.db

if [[ ! -d $backup_dir ]]; then
  mkdir -p -m 700 "$backup_dir"
fi
backup_dir=$(cd "$backup_dir" && pwd)

cid=$("${compose[@]}" ps --status running -q "$service")
if [[ -z $cid ]]; then
  echo "서버 컨테이너가 실행 중이 아니에요. 먼저 띄워 주세요: docker compose -f $here/compose.yml up -d" >&2
  exit 1
fi

# DB와 WAL 크기의 합을 DB 크기로 본다.
db_bytes=$("${compose[@]}" exec -T "$service" sh -c \
  'n=0; for f in "$@"; do if [ -e "$f" ]; then n=$((n + $(stat -c %s "$f"))); fi; done; echo "$n"' \
  sh "$db" "$db-wal")
free_kb=$(df -Pk "$backup_dir" | awk 'NR==2 {print $4}')
need_kb=$(( (db_bytes * 2 + 1023) / 1024 ))
if (( free_kb < need_kb )); then
  echo "백업 폴더의 빈 공간(${free_kb}KB)이 DB 크기의 2배(${need_kb}KB)보다 작아 백업하지 않아요." >&2
  exit 1
fi

stamp=$(date +%Y%m%d-%H%M%S)
name="agent-$stamp.db"
tmp_in_container="/data/.backup-$stamp.db"
partial="$backup_dir/.$name.partial"

cleanup() {
  "${compose[@]}" exec -T "$service" rm -f "$tmp_in_container" >/dev/null 2>&1 || true
  rm -f "$partial"
}
trap cleanup EXIT

# 1) 서버가 도는 중에도 일관된 복사본을 만든다. 2) 복사본을 검사하고 sha256을 낸다.
container_sum=$("${compose[@]}" exec -T "$service" node -e '
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const [src, out] = process.argv.slice(1);
// 컨테이너 안 임시 복사본도 서버 사용자만 읽게 한다.
process.umask(0o077);
// 서버가 쓰는 중이면 잠금이 풀릴 때까지 최대 10초 기다린다.
const live = new DatabaseSync(src, { readOnly: true, timeout: 10000 });
live.prepare("VACUUM INTO ?").run(out);
live.close();
const copy = new DatabaseSync(out, { readOnly: true });
const rows = copy.prepare("PRAGMA integrity_check").all();
copy.close();
if (rows.length !== 1 || rows[0].integrity_check !== "ok") {
  console.error("integrity_check 실패:", JSON.stringify(rows));
  process.exit(1);
}
process.stdout.write(createHash("sha256").update(fs.readFileSync(out)).digest("hex"));
' "$db" "$tmp_in_container")

docker cp -q "$cid:$tmp_in_container" "$partial"
# docker cp는 컨테이너 안 파일 권한을 따르므로 한 번 더 0600으로 맞춘다.
chmod 600 "$partial"

if command -v sha256sum >/dev/null; then
  host_sum=$(sha256sum "$partial" | awk '{print $1}')
else
  host_sum=$(shasum -a 256 "$partial" | awk '{print $1}')
fi
if [[ $host_sum != "$container_sum" ]]; then
  echo "꺼낸 백업의 sha256이 검사한 복사본과 달라요: $host_sum != $container_sum" >&2
  exit 1
fi

mv "$partial" "$backup_dir/$name"
echo "백업 완료: $backup_dir/$name (sha256 $host_sum)"

# 이름에 시각이 들어 있어 이름순이 곧 시간순이다. 최근 keep개만 남긴다.
shopt -s nullglob
backups=("$backup_dir"/agent-*.db)
shopt -u nullglob
excess=$(( ${#backups[@]} - keep ))
for (( i = 0; i < excess; i++ )); do
  rm -f -- "${backups[i]}"
  echo "오래된 백업 삭제: ${backups[i]}"
done
