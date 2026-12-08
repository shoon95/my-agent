import { createServer, type Server } from 'node:http';
import type { Config } from './config.ts';
import { type Db, schemaVersion } from './db.ts';
import { Router } from './http.ts';

export type App = { server: Server; router: Router; db: Db };

/** 라우트를 등록한 HTTP 서버를 만든다(아직 listen하지 않는다). */
export function createApp(config: Config, db: Db): App {
  const startedAt = Date.now();
  const router = new Router(config.appToken);

  // 배포 상태 확인용. 인증 없이 열려 있으니 민감한 정보는 넣지 않는다.
  router.get('/health', () => ({ ok: true }), { public: true });

  router.get('/v1/status', () => ({
    ok: true,
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    schemaVersion: schemaVersion(db),
  }));

  const server = createServer(router.handle);
  return { server, router, db };
}
