import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { BotRegistry } from '../bots/registry.ts';
import type { ConnectionStore } from './store.ts';

/** 바깥 서비스 연결(MCP) 경로와 봇별 연결 고르기. 응답에 토큰 값은 없다. */
export function registerConnectionRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { connections: ConnectionStore; bots: BotRegistry } },
) {
  const { scope } = deps;

  router.get('/v1/connections', ({ user }) => ({ connections: scope(user).connections.list() }));

  /**
   * 새 연결 {name, url, auth?: {header?, token}} → {connection, toolsError}. 만들면 바로 도구 목록을 받는다.
   * 토큰을 주는데 SECRETS_KEY가 없으면 503 secrets_unavailable.
   */
  router.post('/v1/connections', async ({ req, user }) =>
    scope(user).connections.create(await readJson(req)),
  );

  /** 도구 목록을 다시 받는다 → {connection, toolsError}. 받지 못해도 200이고 전 목록은 그대로다. */
  router.post('/v1/connections/:id/refresh', ({ params, user }) =>
    scope(user).connections.refresh(Number(params.id)),
  );

  /** {name?, enabled?, auth?: {header?, token}} */
  router.patch('/v1/connections/:id', async ({ req, params, user }) => ({
    connection: scope(user).connections.update(Number(params.id), await readJson(req)),
  }));

  router.delete('/v1/connections/:id', ({ params, user }) => {
    if (!scope(user).connections.remove(Number(params.id)))
      throw new AppError('not_found', 'not_found', '없는 연결이에요.');
    return { ok: true };
  });

  /** 봇이 쓸 연결을 통째로 바꾼다 {connectionIds}. 지금 목록은 봇 응답의 connectionIds에 있다. */
  router.put('/v1/bots/:id/connections', async ({ req, params, user }) => {
    const { bots, connections } = scope(user);
    if (!bots.get(params.id)) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    const body = await readJson<{ connectionIds?: unknown } | null>(req);
    return { connectionIds: connections.setBotConnections(params.id, body?.connectionIds) };
  });
}
