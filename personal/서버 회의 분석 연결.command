#!/bin/bash
# Mac only. The web sign-in finishes on the server through the SSH callback tunnel.
set -eu
cd "$(dirname "$0")"
exec /opt/homebrew/bin/python3 -B ops/server-login.py
