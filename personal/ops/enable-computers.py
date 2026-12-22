"""Enable the upstream Docker supervisor on a prepared single-user server."""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import yaml


def configure(host, computer, supervisor):
    if not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", host):
        raise ValueError("Expected a DNS name")
    if not all(
        re.fullmatch(
            r"ghcr.io/elie222/rakazo/(computer|app)@sha256:[a-f0-9]{64}", image
        )
        for image in [computer, supervisor]
    ):
        raise ValueError("Use verified image digests")
    upstream = yaml.safe_load(Path("upstream.yml").read_text())["services"]
    config = yaml.safe_load(Path("compose.yaml").read_text())
    services = config["services"]
    for name in ["computer", "supervisor"]:
        services[name] = upstream[name]
    services["computer"]["image"] = computer
    services["supervisor"]["image"] = supervisor
    services["supervisor"]["environment"].update(
        RAKAZO_COMPUTER_IMAGE=computer,
        SANDBOX_COMPUTER_EGRESS="restricted",
        SANDBOX_COMPUTER_DNS="1.1.1.1,8.8.8.8",
    )
    services["api"]["environment"]["RAKAZO_DESKTOP_PHONE_PAIRING"] = "true"
    for name in ["worker", "api"]:
        services[name]["depends_on"]["supervisor"] = upstream[name]["depends_on"][
            "supervisor"
        ]
        services[name]["environment"].update(
            SANDBOX_MAX_COMPUTERS_PER_USER="2",
            SANDBOX_MAX_COMPUTERS_PER_SPACE="2",
        )
    for name, service in services.items():
        if name != "supervisor" and "docker.sock" in str(service):
            raise ValueError("Unexpected Docker access")
    origin = "https://" + host
    settings = {
        "SANDBOX_PROVIDER": "docker",
        "RAKAZO_ALLOWED_HOSTS": host,
        "WEB_ORIGIN": origin,
        "API_URL": origin,
        "RAKAZO_EXTRA_AUTH_ORIGINS": origin + ",http://127.0.0.1:18494",
        "SIGNUPS_ENABLED": "false",
        "RAKAZO_FIRST_ACCOUNT_SETUP": "false",
    }
    # Keep the existing loopback login and cookie names for the private Mac launcher.
    env = [
        line
        for line in Path(".env").read_text().splitlines()
        if line.partition("=")[0] not in settings
    ]
    env.extend(f"{key}={value}" for key, value in settings.items())
    backup = Path("before-computers")
    if not backup.exists():
        backup.mkdir(mode=0o700)
        for file in [".env", "compose.yaml"]:
            shutil.copy2(file, backup / file)
    Path("next.yaml").write_text(yaml.safe_dump(config, sort_keys=False))
    Path("next.env").write_text("\n".join(env) + "\n")
    subprocess.run(
        [
            "docker",
            "compose",
            "--env-file",
            "next.env",
            "-f",
            "next.yaml",
            "config",
            "-q",
        ],
        check=True,
    )
    os.replace("next.yaml", "compose.yaml")
    os.replace("next.env", ".env")


if __name__ == "__main__":
    os.umask(0o077)
    configure(*sys.argv[1:])
