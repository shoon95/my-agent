# 배포

두뇌 서버를 집 서버(mate-service)의 Docker에서 계속 띄우고, 폰은 EC2의 Caddy를 거쳐 Tailscale로 들어온다.

```text
폰 ─HTTPS→ EC2 Caddy ─Tailscale→ 집 서버 :8787 → 컨테이너(server) → 볼륨 my-agent_data(/data)
```

| 파일 | 하는 일 |
| --- | --- |
| `Dockerfile` | 서버 이미지. Node 24, 운영 의존성만, `node` 사용자로 실행, `/health` 검사 |
| `compose.yml` | 서비스 하나. 볼륨 `/data`, 자동 재시작, 로그 순환(10MB×5) |
| `Caddyfile.example` | EC2 Caddy 설정 예시(HTTPS, 이벤트 스트림 버퍼링 끔) |
| `backup.sh` | DB 일관 복사 + 무결성 검사, 최근 7개 보관 |
| `restore.sh` | 백업으로 DB 되돌리기 + `/health` 확인 |

## 처음 띄우기

1. env 파일을 만든다. 이 파일은 `.gitignore`에 있어 commit되지 않는다. 절대 commit하지 않는다.

   ```bash
   cp server/.env.example deploy/server.env
   chmod 600 deploy/server.env
   ```

   - `SIGNUP_CODE`: 가입 코드(16자 이상). `openssl rand -hex 12`로 만든다.
   - `CLAUDE_CODE_OAUTH_TOKEN`: 맥에서 `claude setup-token`으로 받은 토큰.
   - `TRUSTED_PROXIES`: EC2 Caddy의 Tailscale IP.
   - `SECRETS_KEY`: 앱에서 넣은 MCP 토큰을 암호화하는 키. `openssl rand -hex 32`로 만든다. 한 번 정하면 바꾸지 않고 따로 보관한다(잃으면 저장한 토큰을 풀 수 없다). 비우면 토큰 저장만 막힌다.
   - `PUBLIC_URL`: 폰이 이 서버에 닿는 공개 주소(Caddy 도메인, 예: `https://agent.example.com`). MCP 서비스 로그인 뒤 돌아올 콜백 주소(`/v1/oauth/callback`)를 만든다. 비우거나 https가 아니면 로그인 연결만 막힌다.
   - `HOST`, `PORT`, `DATA_DIR`는 compose가 컨테이너 값으로 덮어쓴다(`0.0.0.0`, `8787`, `/data`).

2. 열 주소를 정한다. 기본은 `127.0.0.1:8787`(이 기계 안에서만)이다. Caddy가 들어오게 하려면 집 서버의 Tailscale IP에 묶는다. `deploy/.env`(compose 변수 파일, 이것도 commit 안 됨)에 적는다.

   ```bash
   echo 'MY_AGENT_PUBLISH=100.64.0.10:8787' > deploy/.env
   ```

3. 빌드하고 띄운다.

   ```bash
   docker compose -f deploy/compose.yml up -d --build
   docker compose -f deploy/compose.yml ps        # STATUS가 healthy인지 본다
   curl http://127.0.0.1:8787/health              # 2에서 주소를 바꿨으면 그 주소로
   ```

4. EC2에 `Caddyfile.example`을 고쳐 넣고 `sudo systemctl reload caddy`.

`TRUSTED_PROXIES`에는 컨테이너가 보는 Caddy 주소를 넣는다. 보통 Caddy의 Tailscale IP 그대로다. Docker의 userland-proxy를 쓰는 환경이면 Docker 브리지 게이트웨이 주소(예: `172.17.0.1`)로 보일 수 있다.

## 업데이트

```bash
git pull
docker compose -f deploy/compose.yml up -d --build
docker image prune -f
```

DB 스키마는 서버가 뜰 때 스스로 올린다. 업데이트 전에 `backup.sh`를 한 번 돌려 둔다.

## 매일 백업

```bash
crontab -e
# 매일 03:30. 실패하면 cron이 0이 아닌 종료 코드를 받는다.
30 3 * * * /srv/my-agent/deploy/backup.sh /srv/my-agent-backups >> /var/log/my-agent-backup.log 2>&1
```

- 서버를 멈추지 않고 `VACUUM INTO`로 복사하고, 복사본에 `PRAGMA integrity_check`를 돌린다.
- 백업 폴더의 빈 공간이 DB 크기의 2배보다 작으면 백업하지 않고 실패한다.
- 최근 7개만 남긴다(`KEEP=14`처럼 바꿀 수 있다).
- 백업에는 비밀번호·세션 해시, 대화, 기억이 들어 있다. 백업 파일은 0600, 스크립트가 만드는 폴더는 0700으로 만든다. 이미 있는 폴더는 권한을 바꾸지 않으니 직접 `chmod 700`으로 둔다.
- 백업 대상은 `agent.db`(회원, 대화, 기억, 봇)다. Claude 세션 기록(`/data/claude`)과 봇 작업 폴더(`/data/workspace`)는 넣지 않는다. 잃어도 대화는 새 세션으로 이어진다.
- 백업 폴더는 집 서버 밖(다른 디스크, NAS 등)으로도 한 번 더 복사해 두는 것이 좋다.

## 되돌리기와 매달 연습

```bash
deploy/restore.sh /srv/my-agent-backups/agent-20261208-033000.db
```

- 서버를 멈추고, 백업을 검사하고, 지금 DB(`-wal`, `-shm` 포함)를 볼륨 안 `/data/pre-restore-<시각>/`로 옮긴 뒤 백업을 넣고 다시 띄운다.
- 빈 파일, SQLite가 아닌 파일, 스키마 버전(`user_version`)이나 `users`·`messages` 테이블이 없는 파일, `integrity_check`에 실패한 파일은 거부한다.
- 백업 검사에 실패하면 지금 DB를 건드리지 않고 서버를 그대로 다시 띄운다.
- `pre-restore-*` 폴더는 자동으로 지우지 않는다. 확인이 끝나면 직접 정리한다.

### 복원 연습

매달 한 번 같은 집 서버에서 최신 백업을 연습용 볼륨에 되돌린다. 이 버전으로 빌드한 `my-agent-server:latest` 이미지가 필요하다.
`--drill`은 운영 환경 파일을 읽지 않고 예약·작업자 실행을 끈다. 컨테이너에는 외부 네트워크와 공개 포트가 없어 로그인도 내부에서 검사한다.
운영 비밀 키가 필요한 연결 서비스는 검사하지 않는다.

```bash
deploy/restore.sh --drill "$(ls /srv/my-agent-backups/agent-*.db | tail -1)"
# /health 정상 확인 후, 복원된 계정으로 로그인한다. 암호와 응답 토큰은 출력하지 않는다.
read -rp '이메일: ' email
read -rsp '비밀번호: ' password
printf '\n'
printf '%s\n%s\n' "$email" "$password" | docker compose -p my-agent-drill -f deploy/compose.drill.yml exec -T server node -e '
  const [email,password] = require("node:fs").readFileSync(0,"utf8").split("\n");
  fetch("http://127.0.0.1:8787/v1/auth/login", {
    method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({email,password})
  }).then(r => { console.log("로그인 HTTP", r.status); process.exitCode = r.ok ? 0 : 1; });'
unset email password
docker compose -p my-agent-drill -f deploy/compose.drill.yml down -v
```

로그인이 200이면 성공이다. `down -v`에는 위 연습용 프로젝트와 파일을 함께 지정한다. 운영 프로젝트에서 실행하면 운영 DB 볼륨이 지워진다.

## 로그

```bash
docker compose -f deploy/compose.yml logs -f --tail 100 server
```
