#!/usr/bin/env bash
# 백업 파일로 두뇌 서버 DB를 되돌린다.
# 서버를 멈추고, 지금 DB(-wal, -shm 포함)를 시각이 붙은 폴더로 옮겨 두고, 백업을 넣고, 다시 띄워 /health를 확인한다.
set -euo pipefail

usage() {
  cat <<'EOF'
사용법: deploy/restore.sh <백업 파일>

  예: deploy/restore.sh /srv/my-agent-backups/agent-20261208-030000.db

  지금 DB는 지우지 않고 볼륨 안 /data/pre-restore-YYYYmmdd-HHMMSS/로 옮겨 둔다.
  되돌린 뒤 서버가 /health에 응답하지 않으면 0이 아닌 값으로 끝난다.

환경변수:
  MY_AGENT_ENV_FILE   compose가 읽을 서버 env 파일 (기본 deploy/server.env)
EOF
}

if [[ $# -ne 1 || $1 == -h || $1 == --help ]]; then
  usage
  [[ $# -eq 1 ]] && exit 0
  exit 2
fi

if [[ ! -f $1 ]]; then
  echo "백업 파일이 없어요: $1" >&2
  exit 1
fi
src_dir=$(cd "$(dirname "$1")" && pwd)
src_name=$(basename "$1")

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
compose=(docker compose -f "$here/compose.yml")
service=server
stamp=$(date +%Y%m%d-%H%M%S)

echo "서버를 멈춰요."
"${compose[@]}" stop "$service"

# 파일을 바꾸기 전에 실패하면(백업 검사 실패 등) 지금 DB 그대로 서버를 다시 띄운다.
# shellcheck disable=SC2329 # trap ERR에서 부른다.
restart_on_fail() {
  echo "되돌리기에 실패해 서버를 원래 DB로 다시 띄워요." >&2
  "${compose[@]}" up -d "$service" || true
}
trap restart_on_fail ERR

# 서버가 멈춘 상태에서 같은 볼륨을 붙인 일회용 컨테이너로 파일을 바꾼다.
# 백업을 먼저 검사하고, 통과해야 지금 DB를 옮긴다. 파일 소유자는 서버 사용자(node)로 맞춘다.
# shellcheck disable=SC2016 # 아래 스크립트의 $1, $2는 컨테이너 안에서 풀린다.
"${compose[@]}" run --rm --no-deps -T --user root \
  -v "$src_dir:/restore:ro" \
  --entrypoint sh "$service" -c '
set -eu
src="/restore/$1"
aside="/data/pre-restore-$2"
cp "$src" /data/agent.db.restoring
node -e "
const { DatabaseSync } = require(\"node:sqlite\");
const db = new DatabaseSync(process.argv[1], { readOnly: true });
const rows = db.prepare(\"PRAGMA integrity_check\").all();
db.close();
if (rows.length !== 1 || rows[0].integrity_check !== \"ok\") {
  console.error(\"백업 파일 integrity_check 실패:\", JSON.stringify(rows));
  process.exit(1);
}
" /data/agent.db.restoring || { rm -f /data/agent.db.restoring; exit 1; }
mkdir -p "$aside"
for f in agent.db agent.db-wal agent.db-shm; do
  if [ -e "/data/$f" ]; then mv "/data/$f" "$aside/"; fi
done
mv /data/agent.db.restoring /data/agent.db
chown node:node /data/agent.db "$aside"
echo "지금 DB를 $aside 로 옮기고 백업을 넣었어요."
' sh "$src_name" "$stamp"

trap - ERR

echo "서버를 다시 띄워요."
"${compose[@]}" up -d "$service"

for _ in $(seq 1 30); do
  if "${compose[@]}" exec -T "$service" node -e \
    "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" \
    >/dev/null 2>&1; then
    echo "되돌리기 완료: /health 정상"
    exit 0
  fi
  sleep 2
done

echo "서버가 60초 안에 /health에 응답하지 않아요. 로그를 확인해 주세요: docker compose -f $here/compose.yml logs $service" >&2
echo "이전 DB는 볼륨 안 /data/pre-restore-$stamp/ 에 있어요." >&2
exit 1
