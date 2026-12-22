"""SSH-only sign-in for the Mac launcher on a single-owner server."""

import http.client
import json
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path

HOST = "127.0.0.1:18494"
ORIGIN = "http://" + HOST


def auth(route, payload=None):
    conn = http.client.HTTPConnection(HOST, timeout=45)
    try:
        conn.request(
            "GET" if payload is None else "POST",
            "/api/auth/" + route,
            body=json.dumps(payload).encode() if payload is not None else None,
            headers={"Origin": ORIGIN, "Content-Type": "application/json"},
        )
        response = conn.getresponse()
        return (
            response.status,
            response.read(),
            response.headers.get_all("set-cookie", []),
        )
    finally:
        conn.close()


ROOT = Path.home() / ".local/share/rakazo-personal"


def sync(mode):
    owner = (ROOT / "rakazo-owner").read_text().strip()
    source = (ROOT / "app/ops/owner-account.mjs").read_text()
    proc = subprocess.Popen(
        [
            "docker",
            "compose",
            "exec",
            "-T",
            "-w",
            "/app/packages/auth",
            "api",
            "node",
            "--input-type=module",
            "-e",
            source,
            mode,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        print(json.dumps({"owner": owner}), file=proc.stdin, flush=True)
        for line in proc.stdout:
            msg = json.loads(line)
            if msg.get("done"):
                break
            if not msg.get("sealed"):
                raise SystemExit("Sync unavailable")
            print(line.strip(), flush=True)
            ack = sys.stdin.readline(80).strip()
            if not ack or ack != msg["version"]:
                raise SystemExit("Sync interrupted")
            print(ack, file=proc.stdin, flush=True)
    finally:
        proc.stdin.close()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.terminate()
    if proc.returncode != 0:
        raise SystemExit("Sync stopped")


def main():
    if sys.stdin.isatty() or sys.stdout.isatty():
        raise SystemExit("Use the Mac launcher")
    os.umask(0o077)
    if sys.argv[1:] in (["--watch"], ["--sync"]):
        return sync(sys.argv[1][2:])
    if sys.argv[1:] == ["--settings"]:
        grant = secrets.token_hex(32)
        path = ROOT / "mac-login-grant"
        tmp = ROOT / ("grant-" + secrets.token_hex(16))
        tmp.write_text(grant)
        tmp.replace(path)
        print(grant)
        return
    if sys.argv[1:] == ["--current"]:
        data = json.loads(sys.stdin.buffer.read(4097))
        credentials = {"email": data["email"], "password": data["password"]}
    else:
        password = sys.stdin.buffer.read(129).decode("ascii")
        if not 8 <= len(password) <= 128:
            raise SystemExit("Keychain data unavailable")
        credentials = {"email": "owner@rakazo.test", "password": password}
    if "--setup" in sys.argv:
        code, data, _ = auth("capabilities")
        if code != 200:
            raise SystemExit("Cannot reach setup")
        if json.loads(data).get("firstAccountSetup") is True:
            link = subprocess.check_output(
                [
                    "docker",
                    "compose",
                    "exec",
                    "-T",
                    "api",
                    "node",
                    "dist/cli/first-account-link.js",
                ],
                text=True,
                timeout=40,
            ).strip()
            match = re.fullmatch(
                re.escape(ORIGIN) + r"/sign-up#setup=([A-Za-z0-9_-]{43})", link
            )
            if not match:
                raise SystemExit("Invalid setup link")
            status, _, _ = auth("first-account", {**credentials, "token": match[1]})
            if status != 204:
                raise SystemExit("Setup stopped (HTTP " + str(status) + ")")
    status, body, cookies = auth("sign-in/email", {**credentials, "rememberMe": True})
    if status != 200 or not cookies or not json.loads(body).get("user"):
        raise SystemExit(
            "Sign in using the normal browser screen (HTTP " + str(status) + ")"
        )
    identity = ROOT / "rakazo-owner"
    if (
        identity.exists()
        and json.loads(body)["user"]["id"] != identity.read_text().strip()
    ):
        raise SystemExit("Owner account mismatch")
    print(json.dumps(cookies))


if __name__ == "__main__":
    main()
