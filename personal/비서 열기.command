#!/bin/bash
set -eu
cd "$(dirname "$0")"
url=http://127.0.0.1:18494
if ! curl --max-time 6 -fsS "$url/" -o /dev/null 2>/dev/null; then
  /opt/homebrew/bin/python3 ops/install-mac.py
fi
for i in {1..35}; do
  if curl --max-time 6 -fsS "$url/" -o /dev/null 2>/dev/null; then
    /opt/homebrew/bin/python3 -B ops/open-rakazo.py "$@"
    exit 0
  fi
  sleep 1
done
echo "집 서버의 비서 연결을 확인해 주세요."
exit 1
