#!/bin/sh
# embed.html이 불러오는 noVNC 모듈 50여 개를 페이지 하나로 합친다. 모듈은 서로를 차례로 불러와서,
# 느린 연결에서는 왕복 시간이 쌓여 앱이 기다리는 시간 안에 화면이 뜨지 못한다.
# 사용: bundle-screen.sh <noVNC 폴더> <만들 파일>
set -eu
root=$1
out=$2
entry="$root/.embed-entry.js"
bundle="$(mktemp)"
trap 'rm -f "$entry" "$bundle"' EXIT

awk '/<script type="module">/ { on = 1; next } on && /<\/script>/ { exit } on' "$root/embed.html" > "$entry"
[ -s "$entry" ] || { echo "embed.html has no module script to bundle" >&2; exit 1; }
esbuild "$entry" --bundle --minify --format=esm --target=es2022 --charset=ascii --log-level=warning > "$bundle"

awk -v bundle="$bundle" '
  /<script type="module">/ && !done {
    print
    while ((getline line < bundle) > 0) print line
    skip = done = 1
    next
  }
  skip && /<\/script>/ { skip = 0 }
  !skip
' "$root/embed.html" > "$out"
