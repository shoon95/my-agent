import { type Db, schemaVersion } from '../../infra/db.ts';
import type { Router } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';

/** 배포 상태 확인 경로(/health, /v1/status). startedAt은 서버를 만든 시각이다. */
export function registerStatusRoutes(router: Router<User>, deps: { db: Db; startedAt: number }) {
  const { db, startedAt } = deps;

  // 배포 상태 확인용. 인증 없이 열려 있으니 민감한 정보는 넣지 않는다.
  router.publicGet('/health', () => ({ ok: true }));

  router.get('/v1/status', () => ({
    ok: true,
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    schemaVersion: schemaVersion(db),
  }));
}
