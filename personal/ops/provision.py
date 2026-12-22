"""Generate private runtime credentials only on the target server."""

import json
import os
import secrets
from pathlib import Path

os.umask(0o077)
p = Path("private.env")
if not p.exists():
    db = secrets.token_hex(24)
    key = secrets.token_hex(12)
    secret = secrets.token_hex(32)
    env = dict(
        POSTGRES_PASSWORD=db,
        POSTGRES_USER="recorder",
        POSTGRES_DB="recorder",
        POSTGRES_HOST="db",
        REDIS_URL="redis://redis:6379/0",
        POSTGRES_SSL_REQUIRE="false",
        DJANGO_SSL_REQUIRE="false",
        ALLOWED_HOSTS="localhost,127.0.0.1,api",
        SITE_DOMAIN="localhost:8000",
        DISABLE_EMAIL="true",
        DJANGO_SETTINGS_MODULE="attendee.settings.production",
        DJANGO_SECRET_KEY=secrets.token_hex(48),
        CREDENTIALS_ENCRYPTION_KEY=secrets.token_urlsafe(32) + "=",
        AWS_ACCESS_KEY_ID=key,
        AWS_SECRET_ACCESS_KEY=secret,
        AWS_ENDPOINT_URL="http://storage:8333",
        AWS_DEFAULT_REGION="us-east-1",
        AWS_RECORDING_STORAGE_BUCKET_NAME="meetings",
        ENABLE_CHROME_SANDBOX="true",
        ATTENDEE_LOG_LEVEL="WARNING",
        AWS_EC2_METADATA_DISABLED="true",
    )
    Path("storage.json").write_text(
        json.dumps(
            {
                "identities": [
                    {
                        "name": "recorder",
                        "credentials": [{"accessKey": key, "secretKey": secret}],
                        "actions": ["Admin", "Read", "Write", "List", "Tagging"],
                    }
                ]
            }
        )
    )
    Path(".env").write_text("POSTGRES_PASSWORD=" + db + "\n")
    p.write_text("".join(f"{k}={v}\n" for k, v in env.items()))
