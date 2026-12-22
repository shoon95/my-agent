#!/usr/bin/env bash
# Run in the private deployment directory, after the pinned Attendee build.
set -euo pipefail
umask 077
python3 browser-profile.py
docker compose config --quiet
docker compose up -d --pull never db redis storage
docker compose run --rm -T --no-deps --entrypoint python api manage.py migrate --noinput >migrate.log 2>&1
docker compose run --rm -T --no-deps --entrypoint python api - <<'PY'
import django,os,boto3,uuid
django.setup()
from django.db import transaction
from accounts.models import Organization
from bots.models import Project
from bots.bots_api_utils import create_bot
from bots.bots_api_utils import BotCreationSource
from django.conf import settings
from botocore.exceptions import ClientError
client=boto3.client('s3',endpoint_url=os.environ['AWS_ENDPOINT_URL'])
bucket=os.environ['AWS_RECORDING_STORAGE_BUCKET_NAME']
try:client.head_bucket(Bucket=bucket)
except ClientError as exc:
    if exc.response['ResponseMetadata']['HTTPStatusCode']!=404:raise
    client.create_bucket(Bucket=bucket)
assert not settings.CHARGE_CREDITS_FOR_BOTS
org,_=Organization.objects.get_or_create(name='Personal')
project,_=Project.objects.get_or_create(organization=org,name='Meeting assistant')
data={'meeting_url':'https://meet.google.com/abc-defg-hij','bot_name':'회의 기록 비서 · 녹화 중','deduplication_key':str(uuid.uuid4()),'transcription_settings':{'enabled':False},'recording_settings':{'format':'mp4','view':'speaker_view_no_sidebar','resolution':'720p'},'automatic_leave_settings':{'waiting_room_timeout_seconds':300,'only_participant_in_meeting_timeout_seconds':60,'max_uptime_seconds':7000}}
# No launch or network call to Meet. Only exercise persistence and validation.
with transaction.atomic():
    bot,error=create_bot(data=data,source=BotCreationSource.API,project=project)
    assert bot and not error,error
    assert bot.settings['transcription_settings'].get('enabled') is False
    transaction.set_rollback(True)
print('provider accepted test payload, rolled back before launch')
PY
if ! test -s attendee.key; then
  docker compose run --rm -T --no-deps --entrypoint python api - >key.tmp <<'PY'
import django
django.setup()
from bots.models import Project,ApiKey
project=Project.objects.get(organization__name='Personal',name='Meeting assistant')
print(ApiKey.create(project,'Personal client')[1])
PY
  grep -Eq '^[[:alnum:]]{32}$' key.tmp
  test "$(wc -l < key.tmp)" -eq 1
  mv key.tmp attendee.key
fi
docker compose up -d --pull never worker
for i in $(seq 1 12); do
  if docker compose exec -T worker celery -A attendee inspect ping --timeout 4 2>/dev/null | grep -q 'pong'; then break; fi
  sleep 2
done
bash verify-attendee.sh
docker compose up -d --pull never api
for i in $(seq 1 35); do
  if printf 'header = "Authorization: Token %s"\n' "$(cat attendee.key)" |curl --config - -fs --max-time 3 'http://127.0.0.1:18492/api/v1/bots?limit=1' -o /dev/null; then
    echo 'authenticated API ready'
    exit 0
  fi
  sleep 2
done
echo 'API failed to start' >&2
exit 1
