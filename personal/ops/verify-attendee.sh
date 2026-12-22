#!/usr/bin/env bash
# Local browser/audio test. No external meeting is contacted.
set -euo pipefail
umask 077
docker compose exec -T worker bash -euc '
  export XDG_RUNTIME_DIR="/tmp/xdg-$(id -u)"
  for sock in /tmp/*/pulse/native /tmp/*/native /run/user/*/pulse/native /home/app/.config/pulse/*/native;do
    if [[ -S "$sock" ]]; then export PULSE_SERVER="unix:$sock"; break; fi
  done
  pactl info >/dev/null
  echo audio-server-ready
  command -v chromedriver
  command -v google-chrome
  gst-inspect-1.0 x264enc >/dev/null
  xvfb-run -a python -
' <<'PY'
from selenium import webdriver
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.chrome.options import Options
import shutil, tempfile
with tempfile.TemporaryDirectory(prefix='offline-check-') as profile:
    options=Options()
    options.binary_location=shutil.which('google-chrome')
    for arg in ['--user-data-dir='+profile,'--no-first-run','--disable-background-networking','--disable-sync','--disable-default-apps','--disable-gpu','--window-size=1280,720']:
        options.add_argument(arg)
    driver=webdriver.Chrome(service=Service(shutil.which('chromedriver')),options=options)
    try:
        driver.get('data:text/html,<title>recorder-ready</title><p>offline</p>')
        assert driver.title=='recorder-ready'
        assert len(driver.get_screenshot_as_png())>1000
        print('sandboxed Chrome, virtual screen and H264 ready')
    finally:
        driver.quit()
PY
docker compose exec -T worker celery -A attendee inspect ping --timeout 5 |grep -E 'pong|node.*online'
