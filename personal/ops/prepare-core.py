"""Build an isolated Compose file from upstream.yml. Never rewrite existing credentials."""

import json
import os
import secrets
from pathlib import Path

import yaml

os.umask(0o077)
if Path("compose.yaml").exists():
    raise SystemExit(
        "Existing deployment found. Preserve its service and image settings."
    )
m = yaml.safe_load(Path("upstream.yml").read_text())
for k in list(m["services"]):
    if k not in ("api", "worker", "web", "data-init", "postgres", "migrate"):
        del m["services"][k]
for svc in m["services"].values():
    svc.get("depends_on", {}).pop("supervisor", None)
if "docker.sock" in str(m):
    raise ValueError("Unexpected socket mount")
m["name"] = "rakazo-core"
Path("compose.yaml").write_text(yaml.safe_dump(m, sort_keys=False))
if not Path(".env").exists():
    conf = {
        k: secrets.token_hex(32)
        for k in [
            "POSTGRES_PASSWORD",
            "POSTGRES_APP_PASSWORD",
            "BETTER_AUTH_SECRET",
            "ENCRYPTION_KEY",
            "SCREEN_PROXY_SECRET",
            "SANDBOX_SUPERVISOR_TOKEN",
        ]
    }
    conf.update(
        {
            k: "http://127.0.0.1:18494"
            for k in ["WEB_ORIGIN", "API_URL", "BETTER_AUTH_URL"]
        }
    )
    conf.update(
        {
            "RAKAZO_WEB_PORT": "18494",
            "RAKAZO_API_PORT": "18495",
            "RAKAZO_WEB_BIND": "127.0.0.1",
            "RAKAZO_FIRST_ACCOUNT_SETUP": "true",
            "SIGNUPS_ENABLED": "false",
            "SANDBOX_PROVIDER": "none",
            "CONTENT_ENCRYPTION": "on",
            "RAKAZO_LIVE_MODEL_CATALOG": "off",
            "GRAPHILE_WORKER_CONCURRENCY": "2",
        }
    )
    with Path(".env").open("x") as f:
        for k, v in conf.items():
            print(f"{k}={v}", file=f)
        links = [
            {
                "id": "moa",
                "label": "모아 · 회의 비서",
                "path": "/ext/moa/",
                "trusted": True,
            }
        ]
        f.write(
            "RAKAZO_NAV_LINKS='"
            + json.dumps(links, ensure_ascii=False, separators=(",", ":"))
            + "'\n"
        )
