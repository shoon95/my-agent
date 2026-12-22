"""Install a dedicated web client in the self-hosted deployment's supported
OAuth defaults. Run from the core Compose directory, JSON on stdin only.
No client values in command line, output, repository, or the mobile build.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

KEY = "MCP_OAUTH_DEFAULT_CLIENTS"
SERVERS = [
    "https://" + name + "mcp.googleapis.com" for name in ("gmail", "calendar", "drive")
]


def make_default(credential, origin):
    web = credential.get("web", {})
    if (
        urlsplit(origin).scheme != "https"
        or urlsplit(origin).path
        or web.get("redirect_uris") != [origin + "/mcp/oauth/callback"]
        or not re.fullmatch(
            r"[A-Za-z0-9._-]+\.apps\.googleusercontent\.com", web.get("client_id", "")
        )
        or not re.fullmatch(r"[A-Za-z0-9._-]{8,}", web.get("client_secret", ""))
        or web.get("token_uri") != "https://oauth2.googleapis.com/token"
    ):
        raise SystemExit("Use a dedicated web client with only this service callback.")
    return json.dumps(
        {
            "https://accounts.google.com": {
                "client_id": web["client_id"],
                "client_secret": web["client_secret"],
                "servers": SERVERS,
                "authorization_params": "access_type=offline&prompt=consent",
            }
        },
        separators=(",", ":"),
    )


def atomic(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as out:
        out.write(content)
    os.replace(out.name, path)


def main():
    os.umask(0o077)
    env = Path(".env")
    config = env.read_text()
    origin = re.search(r"^WEB_ORIGIN=(https://[a-z0-9.-]+)$", config, re.MULTILINE)
    if not origin or KEY in config or KEY in os.environ:
        raise SystemExit("Check origin and existing defaults before adding a client.")
    data = make_default(json.load(sys.stdin), origin[1])

    def read_config():
        return json.loads(
            subprocess.check_output(
                ["docker", "compose", "config", "--format", "json"],
                stderr=subprocess.DEVNULL,
            )
        )["services"]

    before = read_config()
    if any(service.get("environment", {}).get(KEY) for service in before.values()):
        raise SystemExit("Existing defaults found.")
    atomic(env, config.rstrip("\n") + "\n" + KEY + "='" + data + "'\n")
    try:
        after = read_config()
        if {
            n for n, v in after.items() if v.get("environment", {}).get(KEY) == data
        } != {"api", "worker"}:
            raise SystemExit(
                "Unexpected Compose service configuration. Restoring environment."
            )
        for services in (before, after):
            for service in services.values():
                service.get("environment", {}).pop(KEY, None)
        if after != before:
            raise SystemExit("Unrelated settings changed. Restoring environment.")
    except BaseException:
        atomic(env, config)
        raise
    print(
        "Validated application defaults for Gmail, Calendar and Drive. Recreate api and worker to apply."
    )


if __name__ == "__main__":
    main()
