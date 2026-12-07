# my-agent

나만의 개인 AI 비서. 폰 앱에서 대화하고, 비서가 먼저 말을 걸고, 일을 시키면 여러 봇에게 나눠 맡겨 처리한다.

- 앱: Expo(React Native), 안드로이드 우선
- 두뇌 서버: Node·TypeScript, [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview)
- 실행: 집 서버(Proxmox)에서 24시간, EC2(Caddy)를 거쳐 폰과 연결

작업 규칙은 [AGENTS.md](AGENTS.md)에 있다.
