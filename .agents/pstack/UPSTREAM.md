# pstack (vendored subset)

- Source: https://github.com/cursor/plugins/tree/main/pstack (pstack 0.15.50)
- Commit: eb55343ae3a4756eb49fee9367d1e870992414b4
- License: MIT (LICENSE, Copyright (c) 2026 Lauren Tan)

mate 워크스페이스(mate-web-reference, 2026-12-04)의 사본을 가져왔다. 원본 이력은 mate 저장소에 있다.
가져오지 않은 것: Cursor 설정·도움말(setup-pstack, poteto-help), 다중 모델 패널(arena, swarm), 프론트·TS 전용(statechart, typescript-best-practices, visual-parity 등), 기타 플레이북.
추가로 가져온 것: correct(2026-12-02, 같은 commit의 원본 그대로). 반복 실수를 검사로 바꾸는 절차이고, 예외 처리 방식(얼린 목록)은 AGENTS.md를 따른다.
이 저장소에 맞춘 수정(2026-12-04): mate-admin 사본(2026-12-03)을 가져와 admin 전용 문구(관리자 화면·vitest·SvelteKit, `pnpm test:unit`)를 mate-web-reference 기준(로컬 Backend에 붙인 화면, `node --test`, Next.js)으로 바꿨다.
my-agent에 맞춘 수정(2026-12-07): mate 전용 문구(로컬 Mate backend, Plane)를 이 저장소 기준(로컬 두뇌 서버, Expo 앱, GitHub 이슈)으로 바꿨다.
