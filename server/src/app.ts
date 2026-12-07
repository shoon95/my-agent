import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { type AgentRunner, SdkRunner } from './agent/runner.ts';
import { ASSISTANT_ID, ChatService } from './chat.ts';
import type { Config } from './config.ts';
import { type Db, schemaVersion } from './db.ts';
import { HttpError, openSse, Router, readJson } from './http.ts';
import { MemoryService } from './memory.ts';
import { Store } from './store.ts';

export type App = { server: Server; router: Router; db: Db; chat: ChatService; memory: MemoryService };

const MAX_MESSAGE_CHARS = 20_000;

/** 라우트를 등록한 HTTP 서버를 만든다(아직 listen하지 않는다). */
export function createApp(config: Config, db: Db, runner: AgentRunner = new SdkRunner()): App {
  const startedAt = Date.now();
  const router = new Router(config.appToken);
  const store = new Store(db);
  // 봇이 파일을 만들 일이 생겨도 이 폴더 밖으로 나가지 않게 작업 폴더를 따로 둔다.
  const workspace = config.dataDir === ':memory:' ? process.cwd() : path.join(config.dataDir, 'workspace');
  if (config.dataDir !== ':memory:') fs.mkdirSync(workspace, { recursive: true });
  const memory = new MemoryService(db, store, runner, { model: config.lightModel, cwd: workspace });
  const chat = new ChatService(store, runner, {
    model: config.mainModel,
    cwd: workspace,
    userName: config.userName,
    timezone: config.timezone,
    memoryBlock: () => memory.promptBlock(),
    onReply: (userText, replyText) => void memory.learn(userText, replyText),
  });

  // 배포 상태 확인용. 인증 없이 열려 있으니 민감한 정보는 넣지 않는다.
  router.get('/health', () => ({ ok: true }), { public: true });

  router.get('/v1/status', () => ({
    ok: true,
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    schemaVersion: schemaVersion(db),
  }));

  /** 비서에게 메시지를 보낸다. 응답은 SSE: user → text(여러 번)·tool → done 또는 error. */
  router.post('/v1/chat', async ({ req, res }) => {
    const body = await readJson<{ text?: unknown }>(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new HttpError(400, 'empty', '보낼 내용이 없어요.');
    if (text.length > MAX_MESSAGE_CHARS) throw new HttpError(400, 'too_long', '메시지가 너무 길어요.');
    const send = openSse(res);
    // 앱 연결이 끊겨도 답은 끝까지 만들어 기록한다(send가 false를 돌려줄 뿐).
    await chat.send(text, (e) => {
      if (e.type === 'user' || e.type === 'done') send(e.type, e.message);
      else if (e.type === 'error') send('error', { message: e.message });
      else send(e.type, e);
    });
    res.end();
  });

  router.get('/v1/messages', ({ url }) => {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 200);
    const before = Number(url.searchParams.get('before')) || undefined;
    return { messages: store.listMessages(ASSISTANT_ID, limit, before) };
  });

  /** 오늘·이번 달 사용량(서버 시간대 기준). 구독으로 쓰면 costUsd는 API 요금으로 환산한 값이다. */
  router.get('/v1/usage', () => {
    const now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    return { today: store.usageSince(day), month: store.usageSince(month) };
  });

  /** 비서가 기억하는 사실. 앱에서 보고 지울 수 있다. */
  router.get('/v1/memory', () => ({ memories: memory.list() }));

  router.delete('/v1/memory/:id', ({ params }) => {
    if (!memory.remove(Number(params.id))) throw new HttpError(404, 'not_found', '없는 기억이에요.');
    return { ok: true };
  });

  const server = createServer(router.handle);
  return { server, router, db, chat, memory };
}
