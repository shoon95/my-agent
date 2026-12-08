# 서버 구조와 계층 규칙

- 상태: 채택 (2026-12-08, GH-58)
- 범위: `server/src`

## 왜 이렇게 나눴나요

- 기능이 늘면서 한 파일(`app.ts`, `chat.ts`)에 경로·규칙·SQL이 섞였습니다. 기능 하나를 고치려면 큰 파일 전체를 읽어야 했습니다.
- 기능 폴더(`modules/<기능>`)로 모으면 그 폴더만 읽고 고칠 수 있습니다.
- 계층 규칙은 import 검사로 지킵니다. 사람이 리뷰에서 매번 찾지 않아도 됩니다.
- 헥사고날처럼 모든 것을 포트로 감싸지는 않습니다. SQLite 하나를 쓰는 개인 서버라 파일만 늘어납니다. 인터페이스는 실제로 바꾸거나 가짜로 대신하는 곳(Claude 실행, 푸시 전송, 도구 묶음)에만 둡니다.

## 폴더

```text
server/src/
  main.ts        진입점: 설정 → DB → compose → listen, 종료 처리
  compose.ts     조립: 어댑터·모듈 만들기, 회원별 묶음, 경로 등록
  core/          기능을 모르는 공통: AppError, 도구 권한 타입, 시간대 계산
  infra/         설정, DB, HTTP 라우터·SSE
  adapters/      바깥 시스템 연결(claude/runner.ts). 기능 모듈을 모른다
  modules/<기능>/
    routes.ts    HTTP 경로. 요청을 읽고 서비스를 부른다
    service.ts, store.ts …  규칙과 SQL. HTTP를 모르고 오류는 AppError로 던진다
```

## 계층 규칙

| # | 규칙 | 어기면 |
| --- | --- | --- |
| 1 | `core/`는 아무것도 가져오지 않는다 | 필요한 타입을 core로 옮기거나, 코드를 그 타입이 있는 곳으로 옮긴다 |
| 2 | `infra/`는 `core/`만 가져온다 | 기능 코드는 함수·인터페이스로 받고 compose에서 연결한다 |
| 3 | `adapters/`는 `core/`·`infra/`만 가져온다 | 타입은 core로, 기능 동작은 compose에서 주입한다 |
| 4 | 모듈에서는 `routes.ts`만 `infra/http`를 가져온다 | 요청·응답 처리를 routes.ts로 옮긴다 |
| 5 | `routes.ts`는 아무도(같은 모듈도) 가져오지 않고, 모듈끼리 고리를 만들지 않는다 | 받는 모듈에 인터페이스를 두고 compose에서 연결한다 |
| 6 | `compose.ts`·`main.ts`만 모든 것을 가져오고, 아무도 이 둘을 가져오지 않는다 | 필요한 것을 맞는 계층 파일로 옮긴다 |

- 고리는 규칙 코드(routes.ts가 아닌 파일)끼리만 셉니다. routes.ts는 아무도 가져오지 않으니 고리에 들 수 없습니다.
- `import type`, `export … from`, 동적 `import()`도 같은 규칙을 따릅니다.
- `src` 바로 아래에는 `main.ts`·`compose.ts`만 둡니다.

## 검사

- `server/scripts/check-layers.ts`가 검사합니다. `pnpm lint`가 부르고, CI `server` 작업에서 돌아갑니다.
- 어긴 곳마다 `파일:줄 → 대상: 이유와 고치는 방법`을 한 줄씩 출력합니다.
- 규칙별 실패 예시는 `server/test/check-layers.test.ts`에 있습니다.

## 이 결정으로 옮긴 것

- `ChatEvent`는 대화 모듈의 이벤트라 `modules/chat/events.ts`에 둡니다. 메시지·실행·할 일·승인 타입을 쓰므로 core에 둘 수 없습니다.
- 도구 권한 타입(`ToolLevel`, `ToolGrant`)과 승인 대기 시간은 `core/tools.ts`로 옮겼습니다. adapters의 runner가 이것만 필요해서 bots 모듈을 몰라도 됩니다.
- 시간대 벽시계 계산은 `core/time.ts`로 옮겼습니다. 루틴 일정과 조용한 시간 설정이 함께 써서 routines ↔ settings 고리가 생겼기 때문입니다.
