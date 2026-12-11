import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { BotRegistry } from '../bots/registry.ts';
import type { PendingLogins } from './oauth.ts';
import type { ConnectionStore } from './store.ts';

/** 로그인이 끝나면 돌아갈 앱 주소(app/app.json의 scheme) */
export const APP_RETURN_URL = 'myagent://oauth';

/** 콜백 결과. 앱 주소에는 이 고정 값과 연결 id, 서버가 만든 handle만 넣는다(받은 값을 옮기지 않는다). */
type Outcome = 'authorized' | 'denied' | 'expired' | 'failed';
const OUTCOME_TEXT: Record<Outcome, string> = {
  authorized: '로그인했어요. 앱으로 돌아가면 연결을 마쳐요.',
  denied: '로그인을 취소했어요. 앱으로 돌아가세요.',
  expired: '로그인 시간이 지났어요. 앱에서 다시 연결해 주세요.',
  failed: '연결하지 못했어요. 앱에서 다시 시도해 주세요.',
};

/** 바깥 서비스 연결(MCP) 경로와 봇별 연결 고르기. 응답에 토큰 값은 없다. */
export function registerConnectionRoutes(
  router: Router<User>,
  deps: {
    scope: (user: User) => { connections: ConnectionStore; bots: BotRegistry };
    logins: PendingLogins;
    now?: () => number;
  },
) {
  const { scope, logins } = deps;
  const now = deps.now ?? Date.now;

  router.get('/v1/connections', ({ user }) => ({ connections: scope(user).connections.list() }));

  /**
   * 새 연결 {name, url, auth?: {header?, token}} → {connection, toolsError}. 만들면 바로 도구 목록을 받는다.
   * 토큰을 주는데 SECRETS_KEY가 없으면 503 secrets_unavailable.
   */
  router.post('/v1/connections', async ({ req, user }) =>
    scope(user).connections.create(await readJson(req)),
  );

  /**
   * 새 Google 연결 {name?} → {connection, toolsError: null}. 이어서 oauth/start로 Google 계정에 로그인한다.
   * 운영자가 Google 클라이언트를 설정하지 않았으면 503 google_unavailable.
   */
  router.post('/v1/connections/google', async ({ req, user }) =>
    scope(user).connections.createGoogle(await readJson(req), now()),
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

  /**
   * 로그인(OAuth) 시작 → {authorizeUrl}. 앱은 이 주소를 브라우저로 열고, 끝나면 myagent://oauth?connection=<id>&result=…로 돌아온다.
   * result=authorized면 함께 온 handle로 finish를 불러야 연결이 끝난다.
   * PUBLIC_URL이 없으면 503 public_url_missing. 서비스가 표준 로그인을 지원하지 않으면 400 oauth_*.
   */
  router.post('/v1/connections/:id/oauth/start', ({ params, user }) =>
    scope(user).connections.oauthStart(Number(params.id), logins, now()),
  );

  /**
   * 로그인 마무리 {handle} → {connection, toolsError}. 시작한 회원이 그 연결로 불러야 한다.
   * handle이 없거나 만료, 이미 썼거나 다른 회원·연결이면 400 oauth_expired(다시 연결해야 한다).
   */
  router.post('/v1/connections/:id/oauth/finish', async ({ req, params, user }) => {
    const body = await readJson<{ handle?: unknown } | null>(req);
    const handle = typeof body?.handle === 'string' ? body.handle : '';
    const got = logins.claim(handle, user.id, Number(params.id), now());
    if (!got)
      throw new AppError(
        'invalid',
        'oauth_expired',
        '로그인 시간이 지났거나 이미 쓴 로그인이에요. 다시 연결해 주세요.',
      );
    return scope(user).connections.oauthFinish(got.login, got.code, now());
  });

  /** 로그인 연결 끊기 → {connection}. 토큰을 지우고 인가 서버에 폐기를 알린다. */
  router.delete('/v1/connections/:id/oauth', async ({ params, user }) => ({
    connection: await scope(user).connections.oauthDisconnect(Number(params.id), now()),
  }));

  /**
   * 인가 서버가 브라우저를 돌려보내는 곳(로그인 없음). state로 로그인을 찾아 한 번만 쓰고, code는 맡겨 둔 채
   * 결과(와 handle)를 들고 앱 주소로 302 보낸다(브라우저가 따라가지 못하면 본문 글을 보여 준다). 토큰 교환은 finish에서 한다.
   * 쿼리에 code·state가 있으므로 이 경로의 주소는 로그에 남기지 않는다(앞단 Caddy도 접근 로그에서 뺀다).
   */
  router.publicGet('/v1/oauth/callback', ({ url, res }) => {
    const q = url.searchParams;
    const p = logins.take(q.get('state') ?? '', now());
    let outcome: Outcome = 'expired';
    let handle = '';
    if (p) {
      const code = q.get('code');
      const iss = q.get('iss');
      outcome = 'failed';
      if (q.has('error')) outcome = q.get('error') === 'access_denied' ? 'denied' : 'failed';
      // 모든 인가 서버가 콜백 하나를 함께 쓴다. iss를 붙인다고 밝힌 서버면 iss가 꼭 있고 같아야 한다(RFC 9207).
      // 밝히지 않은 서버는 iss가 없어도 된다(state가 이미 그 인가 서버에 묶여 있다).
      else if (code && (iss === p.server.issuer || (iss === null && !p.server.issParameterSupported))) {
        handle = logins.park(p, code, now());
        outcome = 'authorized';
      }
    }
    const back = `${APP_RETURN_URL}?${p ? `connection=${p.connectionId}&` : ''}result=${outcome}${handle ? `&handle=${handle}` : ''}`;
    res.writeHead(302, {
      location: back,
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'",
    });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>my-agent</title><p>${OUTCOME_TEXT[outcome]}</p><p><a href="${back}">앱 열기</a></p>`,
    );
  });

  /** 봇이 쓸 연결을 통째로 바꾼다 {connectionIds}. 지금 목록은 봇 응답의 connectionIds에 있다. */
  router.put('/v1/bots/:id/connections', async ({ req, params, user }) => {
    const { bots, connections } = scope(user);
    if (!bots.get(params.id)) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    const body = await readJson<{ connectionIds?: unknown } | null>(req);
    return { connectionIds: connections.setBotConnections(params.id, body?.connectionIds) };
  });
}
