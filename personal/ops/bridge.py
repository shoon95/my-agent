"""Forward only this user's private sockets. Never copy the Mac login."""

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

os.umask(0o077)
here = Path(__file__).resolve().parent
channel = here / "worker.sock"
target = sys.argv[1]
channel.unlink(missing_ok=True)
tunnel = subprocess.Popen(
    [
        "/usr/bin/ssh",
        "-NT",
        "-oBatchMode=yes",
        "-oExitOnForwardFailure=yes",
        "-oForwardAgent=no",
        "-oServerAliveInterval=15",
        "-oServerAliveCountMax=3",
        "-oConnectTimeout=10",
        "-L",
        "127.0.0.1:18491:" + target + "/sockets/web.sock",
        "-L",
        "127.0.0.1:18494:" + target + "/sockets/core.sock",
        "-L",
        str(channel) + ":" + target + "/sockets/worker.sock",
        "my-agent-host",
    ]
)
worker = None


def stop(*_):
    raise SystemExit(0)


signal.signal(signal.SIGTERM, stop)
try:
    for _ in range(60):
        if channel.exists() or tunnel.poll() is not None:
            break
        time.sleep(0.25)
    if tunnel.poll() is not None or not channel.exists():
        sys.exit(1)
    worker = subprocess.Popen(
        [sys.executable, "-B", str(here / "worker.py"), str(channel), "mac"]
    )
    while tunnel.poll() is None and worker.poll() is None:
        time.sleep(2)
    sys.exit(1)
finally:
    for p in [worker, tunnel]:
        if p and p.poll() is None:
            p.terminate()
            try:
                p.wait(timeout=3)
            except subprocess.TimeoutExpired:
                p.kill()
    channel.unlink(missing_ok=True)
