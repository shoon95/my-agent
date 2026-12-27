# 개인 비서 v19와 Pickle 기능 대조

2026년 12월 22일에 [Pickle 도움말](https://www.pickle.com/help) 42개 항목, 개인정보 보호 5개 항목과 연구 글 2개를 대조했다. Pickle 쪽 설명은 공개 자료에 근거한다. 타사 유료 서비스의 기능이나 보안 보장을 독립적으로 실증한 결과는 아니다.

## 처음 써 보기

1. 앱의 **연결 → 네이버 → 브라우저 열기**에서 네이버에 로그인하고 창을 닫는다. 창을 닫아도 서버의 전용 브라우저에 로그인 상태가 남을 수 있다. 전용 비서와 개인 공간을 공유하지 않는다.
2. **메일 설정 맡기기**를 누르면 외부 메일 앱의 접근을 허용할지 묻는다. 동의하면 비서가 IMAP 상태 확인과 활성화를 시도한다. 채팅에 요청이 접수된 것과 실제 설정 완료는 구분한다. 네이버가 본인 확인을 요구하면 직접 처리한다.
3. Android 앱에서는 **자동 확인 연결 → 네이버 메일 연결**을 누르면 비서가 IMAP을 켜고 앱 비밀번호를 만들어 이 휴대폰에 저장한다. 로그인, 본인 확인, 2단계 인증 켜기는 열린 네이버 화면에서 직접 하고 **이어서 연결**을 누른다. iPhone이거나 자동 연결이 멈추면 **내 폰에서 네이버 보안설정 열기**에서 2단계 인증을 설정하고 전용 앱 비밀번호를 한 번 발급한다. 네이버 메일 주소와 앱 비밀번호는 연결 양식에만 입력한다. 서버가 읽기 전용으로 접속을 검증하고 성공해야 연결 정보가 저장된다. [네이버 IMAP 안내](https://help.naver.com/service/30029/contents/21344)와 [앱 비밀번호 발급 안내](https://help.naver.com/service/5640/contents/8584?lang=ko&osType=COMMONOS)를 참고한다.
4. **오늘 → 더 보기 → 비서가 알리는 방법 → 자동 제안**과 **연결 → 중요 메일 알림**을 켠다. 한국 시간 9시·13시·17시·21시에 최근 8통의 제목과 미리보기를 확인한다. HTML은 열지 않고, 첨부파일은 이름과 크기만 확인한다. **오늘 → 더 보기 → 지난 개인 대화**에서 첨부 내용을 물으면 그 파일 하나만 그때 받아 읽는다. 글(txt·csv·md·json·ics, 1MB)과 사진(jpg·png, 5MB)만 읽는다. PDF와 Office 첨부는 Chief와의 1:1 대화에서 물으면 읽는다. 광고나 반복 안내를 제외하고 회신·마감이 중요한 메일을 모델이 고른다. 분류가 틀리거나 도중에 8통보다 많은 메일이 오면 놓칠 수 있다. 알림을 누르면 오늘 화면이 열린다. Android 실시간 연결을 이용하므로 앱 강제 종료, 절전, 네트워크 상태에 영향을 받는다.
5. **오늘·내일 일정 확인**은 네이버 캘린더에서 한국 시간 기준 이틀간의 일정과 충돌을 확인하도록 요청한다. **예약 준비**는 비서가 필요한 조건을 묻고 네이버 지도에서 실제 시간을 찾도록 요청한다. 권한이나 사이트 제한이 있으면 직접 **캘린더 열기** 또는 **지도 열기**를 사용할 수 있다. 예약·취소·결제는 확인을 받도록 지시한다. [코어 승인 모드](../docs/approvals.md)와 사이트별 허용 규칙도 적용되므로 민감한 작업에는 Ask를 사용한다. 예약 성공 여부는 [네이버의 예약 내역](https://help.naver.com/service/11713/contents/5733?lang=ko&osType=COMMONOS)에서 확인한다.
6. **연결 → 개인 금고**에서 사이트 로그인, 카드, 연락처를 입력하고 항목별 봇 접근과 사용 기록을 확인한다. 새 사이트 로그인은 먼저 묻도록 시작한다. v19 개인 앱의 새 카드 입력란에서 보안코드는 받지 않는다. 기존 금고의 항목과 승인 설정은 유지한다.

### 연결 해제

- **연결 → 네이버 → 관리 → 연결 해제**로 휴대폰이나 서버에 둔 앱 비밀번호와 키, 메일 미리보기와 메일 알림 기록을 지운다. 이미 생성된 대화나 초안, 모델에 전달한 요청은 남을 수 있다.
- 서버 브라우저에서 **네이버 로그아웃**을 따로 하고 네이버 보안설정에서 발급한 앱 비밀번호를 삭제한다. 네이버에서 다른 앱까지 쓰고 있다면 다른 앱의 접근에 미칠 영향을 확인한다.
- 휴대폰 알림만 끄면 자동 검토와 다른 실시간 기능은 유지된다. 재로그인 후에는 이 기기의 중요 메일 알림을 다시 켠다. 이 기능에 휴대폰의 다른 앱 알림을 읽는 권한은 필요 없다.

## 공개 도움말과 우리 제품

**지원**은 대응 기능을 열 수 있다는 뜻이다. **일부**는 방식이나 제공 범위에 차이가 있다. **미구현**은 대응하는 동작을 제공하지 않는다. **미검증**은 실제 연결이나 운영 설정에 따라 결과가 달라진다.

| Pickle에서 확인한 항목 | v19에서 가능한 일과 차이 |
| --- | --- |
| [비서 소개](https://www.pickle.com/help/start/what-is-pickle) | 지원 · 여러 봇, 그룹, 개인용 비서와 서버 작업을 함께 사용한다. |
| [화면 구성](https://www.pickle.com/help/start/app-layout) | 지원 · 하단에서 대화, 오늘, 회의, 목표, 연결로 이동한다. |
| [외형 변경](https://www.pickle.com/help/start/change-look) | 일부 · 봇 이름과 프로필을 설정한다. 실시간 3D 캐릭터 편집은 없다. |
| [말투](https://www.pickle.com/help/start/speech-style) | 일부 · 봇별 지침으로 응답 방식과 말투를 조절한다. |
| [기본 대화](https://www.pickle.com/help/chat/basic-chat) | 지원 · 봇과 대화하고 자료를 첨부한다. |
| [음성 통화](https://www.pickle.com/help/chat/voice-call) | 일부 · 음성 기능과 회의 기능을 제공한다. 프로필 캐릭터의 실시간 연기는 없다. |
| [검색](https://www.pickle.com/help/chat/search) | 일부 · 코어 대화 검색과 오늘의 자료 탐색을 사용한다. |
| [다른 대화](https://www.pickle.com/help/chat/other-chats) | 지원 · 봇별 대화와 그룹을 전환한다. |
| [보관함](https://www.pickle.com/help/chat/archive) | 일부 · 대화 자료, 회의 기록과 미니앱 페이지를 각각 다시 연다. |
| [업무 위임](https://www.pickle.com/help/tasks/delegate) | 일부 · 대화에서 업무를 맡긴다. 실패한 작업은 허용 범위에서 복구하거나 개인용 대안을 준비한다. 불분명한 결제와 예약을 자동 재제출하지 않는다. |
| [진행 확인과 취소](https://www.pickle.com/help/tasks/check-and-cancel) | 일부 · 작업 상태를 보고 지원하는 작업을 중단하거나 재개한다. 외부에서 이미 실행된 작업은 자동으로 되돌릴 수 없다. |
| [정기 실행](https://www.pickle.com/help/tasks/scheduled) | 지원 · 봇 루틴과 하루 네 번의 자동 검토, 다시 보기 예약을 사용한다. |
| [결제 전 확인](https://www.pickle.com/help/tasks/confirm-before-payment) | 일부 · 가격과 조건을 확인하도록 지시하고 코어 승인 규칙을 사용한다. 모든 사이트의 결제를 강제로 차단하는 별도 결제 게이트는 없다. |
| [브라우저 넘겨받기](https://www.pickle.com/help/tasks/take-over-browser) | 지원 · 전용 컴퓨터에서 직접 로그인한다. 사용 중인 제어권을 빼앗지 않는다. |
| [먼저 제안하기](https://www.pickle.com/help/tasks/explore-suggestions) | 지원 · 오늘의 제안, 자료, 아이디어, 목표와 후속 확인을 사용한다. |
| [앱 연결](https://www.pickle.com/help/connect/add-connection) | 일부 · Gmail, 캘린더, Drive와 코어 연결 목록을 사용한다. 각 서비스의 앱 등록과 동의 상태에 따라 달라진다. |
| [연결 해제](https://www.pickle.com/help/connect/disconnect) | 지원 · 각 연결을 관리한다. 웹 로그인 세션은 사이트 로그아웃이 별도로 필요하다. |
| [사이트 로그인 저장](https://www.pickle.com/help/connect/save-login) | 지원 · 개인 금고에서 직접 저장하며 새 로그인은 먼저 묻기가 기본이다. |
| [카드 저장](https://www.pickle.com/help/connect/save-card) | 일부 · 코어 금고와 [카드 입력 기능](../docs/bot-secrets.md)을 쓴다. Pickle의 전화기 전용 키와 생체 인증 체계를 재현하지 않았다. |
| [네이버 메일](https://www.pickle.com/help/connect/naver-mail) | 일부 · Android에서는 로그인과 본인 확인만 직접 하고 IMAP 켜기, 앱 비밀번호 발급, 연결을 서버의 고정 코드가 처리한다. 실제 네이버 화면으로는 아직 확인하지 않았다. 발급을 맡는 별도 격리 서비스는 없다. |
| [친구 추가](https://www.pickle.com/help/friends/add) | 일부 · 초대와 그룹이 있다. 연락처 기반 친구 관계와 친구용 QR은 없다. |
| [친구에게 전달](https://www.pickle.com/help/friends/pass-message) | 일부 · 허용된 대화와 그룹에서 내용을 공유한다. 다른 사람의 개인 비서와 자동 중계하는 기능은 없다. |
| [친구 삭제·차단·신고](https://www.pickle.com/help/friends/unfriend-block-report) | 일부 · 봇과 공간 접근을 관리한다. 친구 신고 절차는 없다. |
| [누가 보는지](https://www.pickle.com/help/privacy/who-can-see) | 일부 · 계정과 공간별 접근을 분리한다. 네이버 작업은 소유자 한 명인 공간과 전용 컴퓨터를 검사한다. |
| [공유 설정](https://www.pickle.com/help/privacy/sharing-settings) | 일부 · 봇, 공간, 개인 기억과 연결별 권한이 있다. 친구별 정보 공개 목록은 없다. |
| [대화로 공유 변경](https://www.pickle.com/help/privacy/change-sharing-by-chat) | 일부 · 승인 규칙 제안을 검토할 수 있다. 개인별 공개 범위를 대화 한 번으로 적용하는 기능은 없다. |
| [사용 기록](https://www.pickle.com/help/privacy/activity) | 일부 · 금고 항목별 사용 기록과 작업 내역을 볼 수 있다. 모든 접근에 대한 1년 서명 로그는 없다. |
| [접근 기간](https://www.pickle.com/help/privacy/keep-access) | 일부 · 계정 연결과 기기별 알림을 끌 수 있다. 사용자별 1~30일 접근 만료를 적용하지 않는다. |
| [기기 교체와 키 분실](https://www.pickle.com/help/privacy/new-device-lost-key) | 일부 · 서버 계정으로 다시 로그인한다. 전화기 키를 잃으면 반드시 재등록하는 구조와 다르다. |
| [계정 수정](https://www.pickle.com/help/account/edit-account) | 일부 · 기존 계정 정보 변경과 소유자용 Mac 키체인 갱신 경로가 있다. |
| [알림](https://www.pickle.com/help/account/notifications) | 지원 · 일반 알림에 더해 Android에서 중요 메일 알림을 기기별로 선택할 수 있다. |
| [화면 테마](https://www.pickle.com/help/account/appearance) | 지원 · 밝은 테마와 어두운 테마를 제공한다. |
| [언어](https://www.pickle.com/help/account/language) | 일부 · 코어의 다국어 설정을 사용한다. 개인 비서 추가 화면은 한국어 중심이다. |
| [계정 삭제](https://www.pickle.com/help/account/delete-account) | 미검증 · 계정 접근 차단과 개인 비서 DB·녹화본의 완전 삭제는 별개다. 이번 검증에서 계정을 삭제하지 않았다. |
| [의견 보내기](https://www.pickle.com/help/account/send-feedback) | 미구현 · 개인 배포 전용 사용자 지원 창구가 없다. |
| [사용량](https://www.pickle.com/help/credits/usage-credits) | 일부 · 코어와 모델 제공자별 사용량을 따른다. Pickle 크레딧을 사용하지 않는다. |
| [구독제](https://www.pickle.com/help/credits/plans) | 미구현 · 별도 크레딧 상품을 판매하지 않는다. |
| [초기화권](https://www.pickle.com/help/credits/reset-tickets) | 미구현 · 상용 사용량 초기화권이 없다. |
| [월드](https://www.pickle.com/help/world/start) | 미구현 · 소셜 게임 공간이 없다. |
| [에너지](https://www.pickle.com/help/world/energy-bubbles) | 미구현 · 게임 보상 체계가 없다. |
| [AR 공부](https://www.pickle.com/help/world/ar-study) | 미구현 · 목표와 공부 자료를 만들 수 있으나 AR 동행은 없다. |
| [지도](https://www.pickle.com/help/world/map) | 미구현 · 친구 위치 지도가 없다. 네이버 지도는 예약용으로만 연결한다. |

## 개인정보 보호 페이지 5개

| 원문 | Pickle이 설명하는 방식 | 현재 개인 비서의 경계 |
| --- | --- | --- |
| [개요](https://www.pickle.com/privacy) | 계정 접근에 필요한 비밀 값과 처리할 작업 내용을 구분한다. | 네이버 로그인과 앱 비밀번호는 대화 입력에서 분리한다. 메일 제목과 미리보기는 서버와 선택한 모델에서 처리할 수 있다. 대화 전체가 종단간 암호화된다는 보장은 없다. |
| [암호화](https://www.pickle.com/privacy/encryption) | 전화기에 주 키를 두고 기한이 있는 접근을 허용한다. | Android 앱에서 연결한 네이버 앱 비밀번호는 휴대폰의 Android Keystore 키로 암호화해 두고 서버는 확인할 때만 받는다. 실행 중인 서버가 장악되면 휴대폰에 요청할 수 있다. iPhone과 이전 연결은 사용자별 키와 계정에 묶인 AES-256-GCM으로 서버에 보관하며 암호문과 키가 같은 서버에 있다. 금고와 브라우저 쿠키는 별도 저장 체계다. 서버 관리자에게 키가 숨겨지지 않는다. |
| [격리](https://www.pickle.com/privacy/isolation) | AWS Nitro 기반 환경에서 접근 토큰을 사용하는 구간을 격리한다. | 계정별 디렉터리와 전용 브라우저 컨테이너가 있다. 운영자 접근을 배제하는 하드웨어 격리 환경은 없다. 로그인 세션과 대화 내용은 별개로 관리해야 한다. |
| [통제](https://www.pickle.com/privacy/control) | 연결 해제, 공개 범위, 접근 기간과 기록을 사용자에게 제공한다. | 연결 해제, 기억 삭제, 봇 접근, 기기 알림 선택을 지원한다. 모든 연결에 공통으로 적용되는 기간 제한이나 이미 공유된 대화의 소급 삭제를 제공하지 않는다. |
| [검증](https://www.pickle.com/privacy/verification) | 실행 중인 격리 코드와 공개 소스의 일치 여부를 검증하는 구조를 소개한다. | APK 서명과 배포 파일의 동일성을 확인했다. 클라이언트가 서버의 실행 상태를 원격 증명으로 검증하지 않는다. [공개 코드](https://github.com/pickle-com/credential-enclave)를 이 서버에 설치하지 않았다. |

## 연구 글 2개

- [개인정보 보호 구조](https://www.pickle.com/how-your-pickle-protects-your-privacy)에서 계정 키, 작업을 처리하는 모델, 비서의 기억, 다른 사용자에게 공개할 범위를 각각 따로 다룬다. 이번 변경은 비밀번호와 작업 요청을 분리하고 중요 메일 알림에 본문을 포함하지 않도록 했다. 서버가 복호화에 필요한 파일을 보유하는 점과 사용 기록에 서명하지 않는 점이 남아 있다.
- [실시간 캐릭터 동작](https://www.pickle.com/how-we-make-critter-act-in-real-time)은 음성에 맞춘 얼굴과 머리의 움직임, 신체 동작과 물리 처리, 반응 지연을 줄이는 방법을 설명한다. 현재 대화·회의 기능에는 실시간 3D 연기를 적용하지 않았다. 회의 중 대화 개입과 화면 속 캐릭터 동작은 별도 기능이다.

## 확인한 범위

- [브라우저와 위임 테스트](tests/mail-browser.test.ts)에서 사용자·공간·초대·접근권·기존 봇·제어권을 확인했다. 임의 주소를 받지 않고 지정한 대화에만 요청을 넣는 것과 세션 해제를 검증했다.
- [메일 및 작업 테스트](tests/check.ts)와 [합성 메일 테스트](tests/sources.py)에서 읽기 전용 접근, 민감 자료 제외, 중복 검토 방지, 정기 확인 실패, 알림 표시와 만료를 검사했다. [서버 통합 테스트](tests/lifecycle.mjs)는 모의 알림을 숨긴 뒤 오래된 이전 알림을 다시 내보내지 않는지 검사한다.
- [모바일 화면 테스트](../apps/mobile/components/personal/assistant-entry.test.tsx)에서 설정 동의, 계정 전환과 요청 재시도 처리를 확인했다. Android 에뮬레이터에서 v18에서 v19로 업데이트한 뒤 연결 화면, 카드·로그인 양식과 알림 이동 경로를 확인했다. 웹은 좁은 화면에서 밝은 테마와 어두운 테마를 확인했다.
- 실제 네이버 계정으로 설정을 바꾸거나 메일·일정·예약 화면을 읽지 않았다. 실기기 알림 수신, 실제 사이트에서의 예약 성공, 결제와 메일 발송은 검증하지 않았다. 네이버 페이지 구조와 [사이트의 접근 제한](https://policy.naver.com/policy/disclaimer.html)에 따라 수동 조작이 필요할 수 있다.
