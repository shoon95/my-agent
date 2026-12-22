import os
import plistlib
import shutil
import subprocess
import sys
import time
from pathlib import Path

os.umask(0o077)
root = Path.home() / "Library/Application Support/RakazoPersonal"
root.mkdir(mode=0o700, parents=True, exist_ok=True)
for f in ["bridge.py", "worker.py", "meeting.py"]:
    shutil.copy2(Path(__file__).parent / f, root / f)
remote = subprocess.check_output(
    [
        "ssh",
        "-oBatchMode=yes",
        "my-agent-host",
        'printf %s "$HOME/.local/share/rakazo-personal"',
    ],
    text=True,
)
if not remote.startswith("/home/") or "\n" in remote:
    raise SystemExit("unexpected server path")
name = "local.rakazo.personal"
plist = Path.home() / "Library/LaunchAgents" / (name + ".plist")
plist.parent.mkdir(parents=True, exist_ok=True)
config = dict(
    Label=name,
    ProgramArguments=[sys.executable, "-B", str(root / "bridge.py"), remote],
    WorkingDirectory=str(root),
    RunAtLoad=True,
    KeepAlive=True,
    ThrottleInterval=20,
    EnvironmentVariables={
        "PATH": str(Path.home() / ".local/bin")
        + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    },
    StandardErrorPath=str(root / "service.log"),
    StandardOutPath=str(root / "service.log"),
)
domain = "gui/" + str(os.getuid())
if plist.exists() and plist.read_bytes() == plistlib.dumps(config):
    restart = subprocess.run(
        ["launchctl", "kickstart", "-k", domain + "/" + name], stderr=subprocess.DEVNULL
    )
    if not restart.returncode:
        sys.exit(0)
elif plist.exists():
    subprocess.run(
        ["launchctl", "bootout", domain + "/" + name], stderr=subprocess.DEVNULL
    )
    time.sleep(2)
plist.write_bytes(plistlib.dumps(config))
for attempt in range(4):
    if not subprocess.run(
        ["launchctl", "bootstrap", domain, str(plist)], capture_output=True
    ).returncode:
        break
    time.sleep(2)
else:
    sys.exit("Mac 연결 프로그램을 시작하지 못했어요.")
