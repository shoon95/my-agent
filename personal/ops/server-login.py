"""Log in the meeting worker by forwarding only the Codex OAuth callback."""

import os
import re
import subprocess
import sys
from urllib.parse import parse_qs, urlsplit

SSH = [
    "/usr/bin/ssh",
    "-T",
    "-oBatchMode=yes",
    "-oConnectTimeout=10",
    "-oStrictHostKeyChecking=yes",
    "-oForwardAgent=no",
    "-oExitOnForwardFailure=yes",
    "-oServerAliveInterval=15",
    "-oServerAliveCountMax=3",
]
ENV = """set -eu
umask 077
cd "$HOME/.local/share/rakazo-personal"
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
unset CODEX_HOME OPENAI_API_KEY CODEX_API_KEY OPENAI_BASE_URL
"""
STATUS = (
    ENV
    + """
systemctl --user is-active --quiet personal-codex personal-agent
test -x "$HOME/.local/bin/codex"
if codex login status 2>&1 | grep -q ChatGPT; then echo ready; else echo login; fi
"""
)
VERIFY = (
    ENV
    + """
python3 -B - <<'PY'
import http.client, json, socket, time
for _ in range(25):
    c = http.client.HTTPConnection("127.0.0.1:18491", timeout=4)
    try:
        c.sock = socket.socket(socket.AF_UNIX)
        c.sock.settimeout(4)
        c.sock.connect("sockets/web.sock")
        c.request("GET","/state")
        if json.load(c.getresponse()).get("server"):
            print("ready")
            break
    finally:
        c.close()
    time.sleep(1)
else:
    raise SystemExit("서버 회의 분석기의 연결을 확인할 수 없어요.")
PY
"""
)


def remote(command):
    return subprocess.check_output(
        [*SSH, "my-agent-host", command], text=True, timeout=50
    ).strip()


def authorization(line):
    line = re.sub(r"\x1b\[[0-9;]*m", "", line)
    for url in re.findall(r"https://auth\.openai\.com/oauth/authorize\?[^\s]+", line):
        fields = parse_qs(urlsplit(url).query)
        if fields.get("redirect_uri") in (
            ["http://127.0.0.1:1455/auth/callback"],
            ["http://localhost:1455/auth/callback"],
        ) and fields.get("state"):
            return url
    return None


def connect():
    status = remote(STATUS)
    if status not in ("ready", "login"):
        raise SystemExit("서버의 로그인 상태를 확인하지 못했어요.")
    if "--check" in sys.argv:
        print(status)
        return
    if status == "login":
        print(
            "집 서버의 회의 분석용 ChatGPT 계정을 연결합니다. 브라우저에서 로그인하고 이 창은 열어 두세요.",
            flush=True,
        )
        cmd = [
            *SSH,
            "-L",
            "127.0.0.1:1455:127.0.0.1:1455",
            "my-agent-host",
            ENV + "exec codex login",
        ]
        with subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        ) as child:
            try:
                opened = False
                for line in child.stdout:
                    url = authorization(line)
                    if url and not opened:
                        subprocess.run(["/usr/bin/open", url], check=True)
                        opened = True
                if child.wait() or not opened:
                    raise SystemExit(
                        "연결을 완료하지 못했어요. 다른 Codex 로그인 창을 닫고 다시 시도하세요."
                    )
            finally:
                if child.poll() is None:
                    child.terminate()
    if remote(VERIFY) != "ready":
        raise SystemExit("분석기 준비 상태를 확인하지 못했어요.")
    print("집 서버가 회의 분석을 맡았어요. Mac을 꺼도 됩니다.")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        connect()
    except (OSError, subprocess.SubprocessError) as error:
        raise SystemExit(
            "집 서버 연결 오류가 발생했어요. 네트워크와 SSH 연결을 확인하세요."
        ) from error
