"""Install the per-user, SSH-only Mac login companion without replacing a Keychain key."""

import hashlib
import os
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

os.umask(0o077)
root = Path.home() / "Library/Application Support/RakazoPersonal"
root.mkdir(parents=True, exist_ok=True)
binary = root / "OwnerAccess"
source = Path(__file__).with_name("OwnerAccess.swift")
marker = root / "owner-access.build"
fingerprint = hashlib.sha256(source.read_bytes()).hexdigest()
name = "local.rakazo.owner-sync"
plist = Path.home() / "Library/LaunchAgents" / (name + ".plist")
domain = "gui/" + str(os.getuid())
ssh = [
    "/usr/bin/ssh",
    "-oBatchMode=yes",
    "-oStrictHostKeyChecking=yes",
    "-oConnectTimeout=10",
    "my-agent-host",
]

if not binary.is_file() or not marker.exists() or marker.read_text() != fingerprint:
    tmp = root / "OwnerAccess.new"
    if len(sys.argv) == 2:
        shutil.copyfile(sys.argv[1], tmp)
    else:
        subprocess.run(["/usr/bin/swiftc", "-O", source, "-o", tmp], check=True)
    tmp.chmod(0o700)
    tmp.replace(binary)
    marker.write_text(fingerprint)

public = subprocess.check_output([binary, "--public"], timeout=40)
if len(public) < 600 or len(public) > 1000:
    raise SystemExit("Invalid public key")
# Never replace an existing Mac's registered public key silently.
subprocess.run(
    [
        *ssh,
        """set -eu; umask 077; cd ~/.local/share/rakazo-personal
if [ -s mac-owner.pub ];then cmp -s mac-owner.pub - || exit 70
else (set -C; cat > mac-owner.pub);fi
""",
    ],
    input=public,
    check=True,
    timeout=25,
)
subprocess.run([binary, "--sync"], timeout=35, check=True)
config = {
    "Label": name,
    "ProgramArguments": [str(binary), "--watch"],
    "WorkingDirectory": str(root),
    "RunAtLoad": True,
    "KeepAlive": True,
    "ThrottleInterval": 30,
    "StandardErrorPath": str(root / "owner-sync.log"),
}
plist.parent.mkdir(parents=True, exist_ok=True)
subprocess.run(
    ["launchctl", "bootout", domain + "/" + name],
    check=False,
    stderr=subprocess.DEVNULL,
)
plist.write_bytes(plistlib.dumps(config))
subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True)
print("Mac login sync enabled")
