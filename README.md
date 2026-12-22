# My Agent

봇과 그룹 대화, 회의 기록, 후속 작업을 한곳에서 관리하는 개인 비서다. `main`은 Rakazo 기반 통합 버전이고, [legacy/v1](https://github.com/shoon95/my-agent/tree/legacy/v1)은 전환 전 코드와 개발 기록을 보존한다.

## 시작하기

1. [Rakazo 설치 안내](README.rakazo.md)를 따라 본체를 준비한다. 원본의 배포 링크는 Rakazo를 가리킨다.
2. [개인 비서 설치와 사용법](personal/README.md)에서 전용 서버와 모바일 설정을 확인한다. Mac 보조 프로그램을 쓰면 로컬 SSH 설정에 `my-agent-host`를 등록한다.
3. 테스트에는 [합성 회의 자료](personal/demo/spring.mp4)를 사용한다. 실제 회의는 참석자에게 녹화와 분석에 대해 알리고 동의를 받은 뒤 시작한다.

| 경로                   | 역할                                           |
| ---------------------- | ---------------------------------------------- |
| `apps/mobile`          | Expo 앱, 오늘, 회의, 목표, 연결과 Android 알림 |
| `apps/api`, `apps/web` | 계정, 대화, 봇과 그룹 관리                     |
| `personal`             | 회의 녹화·분석, 메일, 일정 확인과 작업 처리    |
| `packages`             | API 계약, 공통 기능, 데이터 계층과 UI          |
| `infra`                | 컨테이너와 서버 실행 구성                      |

## 개인 비서 검사

Node.js 24, Python 3, FFmpeg가 필요하다. 아래 검사는 실제 계정이나 모델 인증 없이 실행한다.

```sh
cd personal
npm ci --ignore-scripts
npm run check
npm test
npm run test:flow
python3 -B tests/media.py
python3 -B tests/sources.py
```

## 공개 범위

이 저장소는 소스와 합성 테스트 자료를 제공한다. 계정, 인증 파일, 키체인, 앱 서명 키, 녹화본과 운영 데이터는 저장소 밖에 둔다. 공개 릴리스에 개인용 서버 주소나 로그인 링크를 넣지 않는다.

[버전 전환과 원본 추적](MIGRATION.md) · [기능별 지원 범위](personal/PICKLE-COVERAGE.md) · [Apache 2.0](LICENSE) · [제3자 고지](NOTICE)
