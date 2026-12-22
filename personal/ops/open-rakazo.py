"""Open the personal instance in the Mac's default browser without typing a password."""

import http.client
import json
import re
import secrets
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path.home() / "Library/Application Support/RakazoPersonal"
APP = "http://127.0.0.1:18494/"


def has_owner_session(cookie):
    # The session is HTTP-only. Verify it through the same owner gate as the app.
    # Never store a copy, and never send cookies to a redirect or external host.
    if not cookie:
        return False
    conn = http.client.HTTPConnection("127.0.0.1", 18494, timeout=6)
    try:
        conn.request("GET", "/ext/moa/style.css", headers={"Cookie": cookie})
        with conn.getresponse() as response:
            return response.status == 200 and response.getheader(
                "Content-Type", ""
            ).startswith("text/css")
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def launch_cookies(cookie, helper):
    if has_owner_session(cookie):
        return []
    try:
        access = helper.parent / "OwnerAccess"
        if access.is_file():
            subprocess.run(
                [access, "--sync"], stdout=subprocess.DEVNULL, timeout=20, check=False
            )
            result = subprocess.run(
                [access], stdout=subprocess.PIPE, timeout=50, check=False
            )
        if not access.is_file() or result.returncode == 20:
            result = subprocess.run(
                [helper], stdout=subprocess.PIPE, timeout=50, check=False
            )
    except (OSError, subprocess.TimeoutExpired):
        return []
    if result.returncode:
        return []
    cookies = json.loads(result.stdout)
    if not cookies or any("\r" in v or "\n" in v for v in cookies):
        raise SystemExit("로그인을 확인할 수 없어요.")
    return cookies


def settings_cookie():
    result = subprocess.run(
        [
            "/usr/bin/ssh",
            "-oBatchMode=yes",
            "-oStrictHostKeyChecking=yes",
            "-oConnectTimeout=8",
            "my-agent-host",
            "cd ~/.local/share/rakazo-core && python3 -B owner-login.py --settings",
        ],
        check=False,
        timeout=15,
        stdout=subprocess.PIPE,
        text=True,
    )
    token = result.stdout.strip()
    if result.returncode or not re.fullmatch("[0-9a-f]{64}", token):
        raise SystemExit("로그인 설정을 열지 못했어요.")
    return (
        "owner_setup="
        + token
        + "; Path=/ext/moa/login-settings; HttpOnly; SameSite=Strict; Max-Age=600"
    )


def open_app():
    settings = sys.argv[1:] == ["--settings"]
    helper = ROOT / "LocalLogin"
    if not helper.is_file():
        subprocess.run(["/usr/bin/open", APP], check=True)
        return
    # Only the native browser opening a fresh, unpredictable, single-use URL
    # receives the server-issued HTTP-only cookies. No credentials in the URL.
    path = "/" + secrets.token_urlsafe(32)
    done = False

    class Redirect(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            nonlocal done
            if (
                self.headers.get("Host") != address
                or self.path != path
                or self.headers.get("Sec-Fetch-Site", "none") != "none"
                or self.headers.get("Sec-Fetch-Dest", "document") != "document"
                or done
            ):
                self.send_error(404)
                return
            done = True
            cookies = launch_cookies(self.headers.get("Cookie"), helper)
            if settings:
                cookies.append(settings_cookie())
            self.send_response(303)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"
            )
            for value in cookies:
                self.send_header("Set-Cookie", value)
            self.send_header(
                "Location", APP + "ext/moa/login-settings/open" if settings else APP
            )
            self.end_headers()

    with HTTPServer(("127.0.0.1", 0), Redirect) as server:
        server.timeout = 1
        address = "127.0.0.1:" + str(server.server_port)
        subprocess.run(["/usr/bin/open", "http://" + address + path], check=True)
        end = time.monotonic() + 30
        while not done and time.monotonic() < end:
            server.handle_request()
    if not done:
        raise SystemExit("로그인 시간이 지났어요. 다시 열어 주세요.")


if __name__ == "__main__":
    open_app()
