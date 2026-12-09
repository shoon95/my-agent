# syntax=docker/dockerfile:1
# 두뇌 서버 이미지. 빌드 문맥은 server/ 폴더다(compose.yml 참고).
# 서버는 TypeScript를 Node의 타입 제거 기능으로 바로 실행하므로 빌드 단계가 없다.

FROM node:24-bookworm-slim AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
# 운영에 필요한 의존성만 설치한다.
# lockfile에 libc 구분이 없어 pnpm이 같은 CPU의 musl용 Claude 실행 파일(약 380MB)도 받는다.
# 이 이미지는 glibc이고 SDK는 glibc용을 먼저 찾으므로 musl용은 지운다.
RUN pnpm install --frozen-lockfile --prod \
 && rm -rf node_modules/.pnpm/@anthropic-ai+claude-agent-sdk-linux-*-musl@*

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    # Claude 대화 기록(세션)을 볼륨에 둬서 컨테이너를 새로 만들어도 이어서 대화할 수 있게 한다.
    CLAUDE_CONFIG_DIR=/data/claude
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# 봇 브라우저용 Chromium(headless shell)과 그 시스템 라이브러리. 버전은 package.json에 고정한 playwright를 따른다.
# 모든 사용자가 읽는 폴더에 두어 아래 node 사용자로 띄운다.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN node node_modules/playwright/cli.js install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/*
COPY package.json ./
COPY src ./src
# 새 named volume은 이 폴더의 소유자(node)를 그대로 물려받는다.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/main.ts"]
