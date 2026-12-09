# my-agent 작업자

내 컴퓨터(맥북, Mac mini, 리눅스 집 서버)에서 도는 작은 프로그램이다. 두뇌 서버에 작업자 토큰으로 연결해 이 컴퓨터가 켜져 있음을 알린다. 런타임 의존성 없이 Node 24 이상만 있으면 된다.

- 연결되면 서버가 알려 준 간격(기본 30초)으로 하트비트를 보낸다. 앱의 컴퓨터 목록에 켜짐으로 보인다.
- 끊기면 1초부터 2배씩, 최대 30초 간격(±20%)으로 다시 연결한다.
- 종료 코드: `0` 정상 종료(Ctrl+C, SIGTERM), `1` 설정 오류, `2` 토큰이 맞지 않음(앱에서 토큰을 다시 만들었을 때도). 2이면 앱에서 새 토큰을 받아 넣고 다시 켠다.

## 설정과 실행

앱에서 컴퓨터를 등록하면 작업자 토큰(`wk_...`)을 한 번만 보여 준다. 서버 주소와 함께 설정 파일에 넣는다. 환경 변수 `MY_AGENT_URL`, `MY_AGENT_WORKER_TOKEN`이 있으면 그 값이 먼저다.

```bash
mkdir -p ~/.config/my-agent-worker
echo '{ "url": "https://두뇌-서버-주소", "token": "wk_..." }' > ~/.config/my-agent-worker/config.json
chmod 600 ~/.config/my-agent-worker/config.json   # 다른 사용자가 읽을 수 있으면 시작할 때 경고한다
node src/main.ts                                  # 또는 pnpm start
```

## 상시 실행

토큰은 서비스 파일이 아니라 설정 파일에 둔다. 경로는 내 환경에 맞게 바꾼다(`which node`).

macOS(launchd): `~/Library/LaunchAgents/com.my-agent.worker.plist`

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.my-agent.worker</string>
  <key>ProgramArguments</key>
  <array><string>/opt/homebrew/bin/node</string><string>/Users/나/my-agent/worker/src/main.ts</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>/tmp/my-agent-worker.log</string>
  <key>StandardErrorPath</key><string>/tmp/my-agent-worker.log</string>
</dict></plist>
```

`launchctl bootstrap gui/$(id -u) <plist 경로>`로 켜고 `launchctl bootout gui/$(id -u)/com.my-agent.worker`로 끈다. launchd는 종료 코드 2에도 다시 켜므로, 새 토큰을 넣은 뒤 `launchctl kickstart -k gui/$(id -u)/com.my-agent.worker`로 다시 켠다.

리눅스(systemd 사용자 서비스): `~/.config/systemd/user/my-agent-worker.service`

```ini
[Unit]
Description=my-agent worker
After=network-online.target

[Service]
ExecStart=/usr/bin/node %h/my-agent/worker/src/main.ts
Restart=on-failure
RestartSec=10
# 토큰이 틀리면(2) 다시 켜지 않는다.
RestartPreventExitStatus=2

[Install]
WantedBy=default.target
```

`systemctl --user enable --now my-agent-worker`로 켜고, 로그인하지 않아도 돌게 `loginctl enable-linger $USER`를 한 번 한다. 로그는 `journalctl --user -u my-agent-worker -f`.
