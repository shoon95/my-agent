"""Adapt the upstream browser profile for runc's mount checks and modern glibc."""

import json
from pathlib import Path

source = Path("attendee/bots/web_bot_adapter/chrome_seccomp.json")
profile = json.loads(source.read_text())
names = {rule.get("name") for rule in profile["syscalls"]}
for name in ("statx", "close_range", "rseq", "faccessat2"):
    if name not in names:
        profile["syscalls"].append(
            {"name": name, "action": "SCMP_ACT_ALLOW", "args": None}
        )
if "clone3" not in names:
    profile["syscalls"].append(
        {"names": ["clone3"], "action": "SCMP_ACT_ERRNO", "errnoRet": 38}
    )
Path("browser.json").write_text(json.dumps(profile))
