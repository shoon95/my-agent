#!/usr/bin/env bash
set -euo pipefail
umask 077
root="$HOME/.local/share/rakazo-personal"
cd "$root"
install -d -m 700 sockets "$HOME/.config/systemd/user"
ln -sfn "$HOME/.local/opt/meeting-codex/ffmpeg" app/ops/ffmpeg
cli="$(readlink -f "$HOME/.local/bin/codex" || true)"
if [[ ! -x "$cli" || ! -x "$(dirname "$cli")/codex-code-mode-host" ]]; then
  echo "Check the complete Codex package before using live web search. The CLI and its code mode host must be installed together." >&2
fi
for svc in personal-agent personal-codex; do
  if [ "$svc" = personal-agent ];then
   cmd="$root/runtime/bin/node $root/app/dist/server.mjs"
  else
   cmd="/usr/bin/python3 -B $root/app/ops/worker.py $root/sockets/worker.sock server"
  fi
  cat > "$HOME/.config/systemd/user/$svc.service" <<EOF
[Unit]
Description=Private Rakazo $svc
[Service]
WorkingDirectory=$root
Environment=AGENT_APP=$root/app
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
UMask=0077
ExecStart=$cmd
Restart=on-failure
RestartSec=4
Nice=5
NoNewPrivileges=yes
PrivateTmp=yes
[Install]
WantedBy=default.target
EOF
done
systemctl --user daemon-reload
systemctl --user enable personal-agent.service personal-codex.service
systemctl --user restart personal-agent.service personal-codex.service
sleep 1
systemctl --user is-active personal-agent personal-codex
curl --fail -so /dev/null --unix-socket "$root/sockets/web.sock" http://127.0.0.1:18491/state
