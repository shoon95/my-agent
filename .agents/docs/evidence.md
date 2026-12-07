# 화면 증거

앱 화면 PR은 사용자가 눈으로 확인할 증거를 남긴다. pstack의 Prove It Works를 이 저장소에서 지키는 방법이다.

## 흐름

1. **서버.** 이 worktree의 `server/`를 로컬에서 띄운다. 합성 데이터와 테스트용 `APP_TOKEN`만 쓰고, 실제 기억 데이터나 운영 토큰은 쓰지 않는다. 운영 서버(mate-service)에 붙인 화면은 이 변경의 증거가 되지 않는다.
2. **앱.** `app/`에서 Expo dev 서버를 띄우고 안드로이드 에뮬레이터(또는 iOS 시뮬레이터)에서 연다. 서버 주소는 로컬 서버로 맞춘다.
3. **시나리오.** 바뀐 화면의 정상 경로와 중요한 실패 경로(서버 끊김, 빈 목록, 승인 거절 등)를 정한다.
4. **캡처.** 바뀐 화면의 PNG와 필요하면 짧은 녹화를 남긴다.
5. **확인.** 캡처를 직접 열어 시나리오대로 보이는지, 화면이 로컬 서버의 실제 응답을 보여 주는지 본다.
6. **업로드.** `.agents/bin/evidence-upload <key> <파일...>`. 출력되는 `경로, sha256, 링크`를 manifest와 댓글에 쓴다. 공개될 수 있으니 합성 데이터 화면만 올린다.
7. **설명.** 해당 GitHub 이슈에 댓글로 시나리오, 기대 → 실제 결과, 근거(관련 테스트), 링크를 남긴다.
8. **manifest.** `build/reports/pr-evidence/<key>.json`을 commit 직전 상태로 만든다. `.agents/bin/workflow guard commit`이 검사한다.
9. **PR.** 본문 `## 화면 증거`에 이슈 댓글 링크와 증거 링크를 넣는다.

화면으로 보여 줄 수 없는 변경이면 `mode: unavailable`로 사유와 대체 검증을 남기고 PR 본문에 화면 미검증을 밝힌다. 서버·하네스·문서 변경은 `unavailable`이 기본이다.

## 도구 준비 (한 번)

- `rclone`과 Drive remote. 기본 이름은 `agent-evidence:agent-evidence`이고 `AGENT_EVIDENCE_REMOTE`로 바꿀 수 있다(예: mate에서 쓰던 remote의 하위 폴더).
- JPEG·녹화 검사에는 `ffmpeg`가 필요하다. PNG는 없어도 된다.

## manifest

```json
{
  "issue": "<key>", "head": "<git HEAD>", "subject_sha256": "<.agents/bin/pr-evidence.py의 subject_digest>",
  "mode": "ui", "environment": "...", "captured_at": "<ISO-8601>", "scenario": "...", "limitations": "...",
  "artifacts": [{"path": "<로컬 절대경로>", "sha256": "...", "url": "<증거 링크>"}]
}
```

`unavailable`이면 `artifacts` 대신 `unavailable_reason`과 `alternative_validation`(command, result, log_path, sha256)을 쓴다.
