"""Run in the Attendee API container. No external meeting, model call or persistent test records."""

import time
import uuid
from urllib.parse import urlsplit

import django
import requests

django.setup()
from bots.bots_api_utils import BotCreationSource, create_bot
from bots.models import (
    ApiKey,
    ChatMessage,
    ChatMessageToOptions,
    Participant,
    Project,
    RecordingStates,
    TranscriptionProviders,
    Utterance,
)
from django.core.files.base import ContentFile
from django.db import transaction
from rest_framework.test import APIClient

project = Project.objects.get(organization__name="Personal", name="Meeting assistant")
with transaction.atomic():
    op = str(uuid.uuid4())
    api = APIClient(HTTP_HOST="localhost")
    api.credentials(
        HTTP_AUTHORIZATION="Token " + ApiKey.create(project, "temporary test " + op)[1]
    )
    bot, error = create_bot(
        data={
            "meeting_url": "https://meet.google.com/abc-defg-hij",
            "bot_name": "테스트 기록 비서",
            "transcription_settings": {"enabled": False},
            "recording_settings": {
                "format": "mp4",
                "view": "speaker_view_no_sidebar",
                "resolution": "720p",
            },
            "deduplication_key": op,
        },
        source=BotCreationSource.API,
        project=project,
    )
    assert bot and not error
    path = "/api/v1/bots/" + bot.object_id
    listing = api.get("/api/v1/bots", {"deduplication_key": op})
    assert listing.status_code == 200, listing.status_code
    assert listing.json()["results"][0]["id"] == bot.object_id
    person = Participant.objects.create(bot=bot, uuid=op, full_name="테스트")
    msg = ChatMessage.objects.create(
        bot=bot,
        participant=person,
        text="@비서 안내문 초안",
        timestamp=int(time.time()),
        to=ChatMessageToOptions.EVERYONE,
    )
    page = api.get(path + "/chat_messages", {"updated_after": "2025-01-01T00:00:00Z"})
    assert page.status_code == 200, page.status_code
    first = page.json()["results"][0]
    assert (
        first["sender_uuid"] == op
        and first["text"] == msg.text
        and first["id"] == msg.object_id
    )
    print("chat received, sender and deduplication checked")
    watch, error = create_bot(
        data={
            "meeting_url": "https://meet.google.com/xyz-abcd-uvw",
            "bot_name": "실시간 제안 시험",
            "transcription_settings": {
                "enabled": True,
                "meeting_closed_captions": {"google_meet_language": "ko-KR"},
            },
            "recording_settings": {
                "format": "mp4",
                "view": "speaker_view_no_sidebar",
                "resolution": "720p",
            },
            "deduplication_key": str(uuid.uuid4()),
        },
        source=BotCreationSource.API,
        project=project,
    )
    assert watch and not error, error
    recording = watch.recordings.get(is_default_recording=True)
    assert (
        recording.transcription_provider
        == TranscriptionProviders.CLOSED_CAPTION_FROM_PLATFORM
    )
    phrase = "이건 확인해 볼 필요가 있겠네요."
    Utterance.objects.create(
        recording=recording,
        participant=Participant.objects.create(
            bot=watch, uuid=str(uuid.uuid4()), full_name="시험"
        ),
        timestamp_ms=int(time.time() * 1000),
        duration_ms=3000,
        source=Utterance.Sources.CLOSED_CAPTION_FROM_PLATFORM,
        transcription={"transcript": phrase},
        audio_blob=b"",
    )
    captions = api.get(
        "/api/v1/bots/" + watch.object_id + "/transcript",
        {"updated_after": "2025-01-01T00:00:00Z"},
    )
    assert (
        captions.status_code == 200
        and captions.json()[0]["transcription"]["transcript"] == phrase
    )
    print("Korean platform captions and in-progress transcript checked")
    rec = bot.recordings.get(is_default_recording=True)
    assert rec.transcription_provider == TranscriptionProviders.NO_TRANSCRIPTION
    rec.state = RecordingStates.COMPLETE
    data = b"synthetic-recording-" + op.encode()
    rec.file.save("checks/" + op + ".mp4", ContentFile(data), save=False)
    try:
        rec.save()
        status = api.get(path).json()
        assert status["recording_state"] == "complete"
        result = api.get(path + "/recording")
        assert result.status_code == 200, result.status_code
        url = result.json()["url"]
        u = urlsplit(url)
        assert (
            u.scheme == "http"
            and u.netloc == "storage:8333"
            and u.path.startswith("/meetings/")
        ), (u.scheme, u.hostname)
        response = requests.get(url, allow_redirects=False, timeout=10)
        assert response.status_code == 200 and response.content == data, (
            response.status_code
        )
        print("private recording, disabled transcription and signed download checked")
    finally:
        rec.file.delete(save=False)
    transaction.set_rollback(True)
print("temporary records rolled back")
