# 통합 버전으로 전환하기

## 기준점

- [이전 main](https://github.com/shoon95/my-agent/commit/1aab4d59a89499485e551686f17c92dd4c2bc3b7)을 `legacy/v1`에 보존했다. 기존 커밋은 통합 버전의 부모 이력에도 남는다.
- [Rakazo 원본](https://github.com/elie222/rakazo/tree/de4a4dcd0c59677065b0d0afc45ceb15307ee08f)에 개인 비서 v19까지의 변경을 반영한 스냅샷이다. 원본의 배포 워크플로, 조직 전용 봇 설정 및 로컬 커밋의 작성자 정보는 가져오지 않았다.
- 전환 자체는 서비스 배포, 앱 서명, 계정 생성이나 데이터 이관을 실행하지 않는다. v1 서버 데이터는 v1에서 관리한다.

## 원본에서 변경한 범위

- `personal/`에 회의 녹화와 분석, 실시간 제안, 메일 검토, 작업 복구, Mac 보조 프로그램과 테스트를 추가했다.
- `apps/mobile/`에 개인용 빌드, 대화·회의·목표·연결 화면, 금고 바로가기와 Android 알림을 추가했다.
- `apps/api/src/auth/`, `apps/web/src/pages/auth/`, `packages/core/src/`의 최초 계정 설정과 로그인 검사를 조정했다.
- 기존 저장소의 PR 절차를 유지하고 비밀값 없이 동작하는 검사를 구성했다. 원본의 `.gitignore`와 `.dockerignore`에 개인 인증 자료 및 로컬 결과물 제외 규칙을 추가했다. 원본 안내서는 `README.rakazo.md`에 둔다.
- Mac 보조 프로그램의 서버 대상은 로컬 SSH 별칭 `my-agent-host`로 지정한다. 기존 앱과 통신하는 URL 스킴은 유지한다.
- `scripts/checks/`에서 원본 배포 워크플로에만 적용되는 두 검사를 이 저장소의 CI 구성에 맞춰 수정했다.

## 최초 계정과 권한 확인

[원본 API](https://github.com/elie222/rakazo/blob/de4a4dcd0c59677065b0d0afc45ceb15307ee08f/apps/api/src/auth/first-account.ts)와 [이전한 API](apps/api/src/auth/first-account.ts)의 최초 계정 입력 검사 차이는 아래와 같다. [웹 설정 화면](apps/web/src/pages/auth/Auth.tsx)도 같은 최솟값을 사용한다.

```diff
-  password: z.string().min(16).max(MAX_PASSWORD_LENGTH),
+  password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
-                  minLength={16}
+                  minLength={MIN_PASSWORD_LENGTH}
```

- [공통 길이 제한](packages/core/src/account/password-policy.ts)은 8~128자다. [설정 테스트](apps/api/src/auth/first-account.postgres.test.ts)는 7자를 거절한 뒤 같은 일회용 링크로 8자를 받아들이는지 확인한다.
- 최초 설정 링크의 토큰 검사, 기존 계정 유무 재확인, 트랜잭션 안의 토큰 소비와 관리자 지정 로직은 원본과 같다. [개인용 로그인 도우미](packages/core/src/account/personal-login.ts)는 입력 검사와 오류 안내를 담당한다.
- 원본의 DB 구조(스키마와 migration)는 그대로 유지한다. `packages/db`의 메시지 저장 코드에는 바깥 글을 읽은 차례라는 표시를 더했다. `packages/adapters`에는 설정했을 때만 켜지는 [개인 비서 자료 받기](packages/adapters/src/runs/turn/personal-context.ts)와 [Google 권한 줄이기](packages/adapters/src/mcp/oauth/mcp-oauth-default-clients.ts)를 더했다. 개인 비서의 [SQLite 테이블 정의](personal/src/store.ts)는 별도다. CI는 테스트 전용 PostgreSQL을 새로 띄우고 그 안에서만 스키마를 적용한다. 운영 DB 주소나 인증정보는 사용하지 않는다.
- [봇 간 연쇄 전달](packages/core/src/bots/bot-messages.ts)은 100회를 초과하면 중단한다. [회의 채팅의 선제적 질문](personal/src/meeting-offers.ts)은 회의별로 제안을 켜야 동작한다. 시도 간격은 최소 90초이고 제안 번호가 8을 넘으면 전송하지 않는다.

원본을 가져온 뒤 아래 명령으로 인증 경로만 따로 대조할 수 있다.

```sh
git diff de4a4dcd0c59677065b0d0afc45ceb15307ee08f HEAD -- apps/api/src/auth apps/web/src/pages/auth packages/core/src/account packages/core/src/index.ts
```

## 개인 비서의 운영 경계

- `bind-owner.sh`는 관리자가 한 명일 때만 소유자 식별자를 등록하고 실행 중인 개인 비서를 다시 시작한다. 등록 값과 작업 공간 소유자가 다르면 개인 기능을 열지 않는다.
- [로그인 설정](personal/src/login-settings.ts)에서 소유자로 로그인한 Mac의 전용 도우미를 거친 경우에만 현재 비밀번호 재입력을 10분간 생략할 수 있다. 일반 웹과 Android에서는 현재 비밀번호가 필요하다.
- Mac 키체인 동기화를 사용할 때는 본체의 스키마와 `rakazo_app` 역할을 준비한 뒤 DB 관리자로 [owner-sync.sql](personal/ops/owner-sync.sql)을 적용한다. `personal_owner.delivery`는 본체의 일반 마이그레이션에 포함되지 않는다. 백업에는 이 스키마와 소유자 계정의 같은 시점 데이터를 함께 포함하고 접근을 제한한다. 복원 후 스크립트를 다시 적용해 권한을 확인하며, 이전 키체인 전달 대기분을 재전송하기 전에 계정과 버전이 유효한지 확인한다. v1 DB를 연결하거나 자동 변환하지 않는다.
- 설치 링크는 만료되지 않으며 URL을 아는 사람이 APK를 받을 수 있다. 로그인 QR은 별도다. 설치 식별자와 발급한 URL, 서명 자료, 메일 저장 파일, DB 백업은 저장소에 넣지 않는다.
- v19 스냅샷 이후 반영한 알림 경로와 메일 수신 유지 수정은 다음 Android 빌드부터 적용된다. 중요 메일 알림을 켜면 봇이 작업하지 않는 동안에도 수신 상태 알림이 표시된다.

## 원본 업데이트

새 복제본에서는 한 번만 아래 명령을 실행한다. `origin`은 이 저장소이며 `upstream`은 원본 변경을 검토하는 용도다.

```sh
git remote add -t main --no-tags upstream https://github.com/elie222/rakazo.git
git remote set-url --push upstream DISABLED
git fetch upstream main
git diff --stat de4a4dcd0c59677065b0d0afc45ceb15307ee08f upstream/main -- apps packages infra
```

두 프로젝트는 별도 이력을 갖는다. 필요한 변경을 작업 브랜치에 적용하고 개인 비서와 앱 검사를 거친 뒤 PR로 반영한다. 원본 CI와 릴리스 설정에는 다른 조직의 권한과 환경이 필요하므로 별도로 검토한다.

## 이전 버전 확인

```sh
git fetch origin legacy/v1
git worktree add --detach ../my-agent-v1 origin/legacy/v1
```

전환을 되돌리는 경우 병합 커밋을 되돌리는 PR을 만든다. 실행 중인 서비스와 데이터 복구는 별도 절차로 진행한다.
