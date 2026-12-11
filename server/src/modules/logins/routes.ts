import { AppError } from '../../core/errors.ts';
import { pageParams } from '../../infra/http/params.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import { LOGIN_REQUEST_STATUSES, type LoginRequestStatus, type LoginService } from './service.ts';

/**
 * 봇 브라우저 로그인 경로. 응답에는 아이디·비밀번호·코드 값을 넣지 않는다.
 * clearCookies는 저장 로그인을 지울 때 그 봇 프로필에서 그 사이트 쿠키를 지운다. 쿠키를 지우지 못하면 저장 로그인도 지우지 않는다.
 */
export function registerLoginRoutes(
  router: Router<User>,
  deps: {
    scope: (user: User) => { logins: LoginService };
    clearCookies: (userId: number, botId: string, origin: string) => Promise<void>;
  },
) {
  const { scope, clearCookies } = deps;

  /** 로그인·인증 코드 요청 목록. status로 거를 수 있다. */
  router.get('/v1/logins/requests', ({ url, user }) => {
    const status = url.searchParams.get('status');
    if (status !== null && !(LOGIN_REQUEST_STATUSES as readonly string[]).includes(status))
      throw new AppError(
        'invalid',
        'bad_status',
        `status는 ${LOGIN_REQUEST_STATUSES.join(', ')} 중 하나예요.`,
      );
    const opts = { status: (status as LoginRequestStatus | null) ?? undefined, limit: pageParams(url).limit };
    return { requests: scope(user).logins.list(opts) };
  });

  /**
   * 요청에 값을 보낸다. 로그인은 { username, password, save: 'session' | 'password' }, 인증 코드는 { code }.
   * 서버가 칸에 넣고 결과는 login_request 이벤트(succeeded·failed)로 알린다. 응답은 answered 상태다.
   */
  router.post('/v1/logins/requests/:id', async ({ req, params, user }) => {
    const body = await readJson<unknown>(req, 4096);
    const request = scope(user).logins.answer(Number(params.id), body);
    if (!request) throw new AppError('not_found', 'not_found', '없는 로그인 요청이에요.');
    return { request };
  });

  /** 요청을 거절한다. 기다리던 봇은 거절됐다고 듣는다. */
  router.post('/v1/logins/requests/:id/deny', ({ params, user }) => {
    const request = scope(user).logins.deny(Number(params.id));
    if (!request) throw new AppError('not_found', 'not_found', '없는 로그인 요청이에요.');
    return { request };
  });

  /** 봇·사이트별 로그인 상태(저장 방식, 연속 실패, 멈춤). 값은 없다. */
  router.get('/v1/logins', ({ user }) => ({ logins: scope(user).logins.listSaved() }));

  /** 저장 로그인의 사용 기록: 그 봇·사이트의 로그인·인증 코드 요청(언제, 어느 실행, 결과). 값은 없다. */
  router.get('/v1/logins/:id/requests', ({ params, url, user }) => {
    const { logins } = scope(user);
    const saved = logins.saved(Number(params.id));
    if (!saved) throw new AppError('not_found', 'not_found', '없는 저장 로그인이에요.');
    const { botId, origin } = saved;
    return { requests: logins.list({ botId, origin, limit: pageParams(url).limit }) };
  });

  /**
   * 저장 로그인을 지운다: 그 봇 브라우저의 그 사이트 쿠키, 봉인한 값, 실패 횟수(멈춤 풀림).
   * 쿠키를 먼저 지운다. 못 지우면(browser_busy 등) 409로 답하고 저장 로그인은 남겨 다시 지울 수 있게 한다.
   */
  router.delete('/v1/logins/:id', async ({ params, user }) => {
    const logins = scope(user).logins;
    // 이 회원의 것인지 먼저 확인한 뒤에만 브라우저를 건드린다.
    const found = logins.saved(Number(params.id));
    if (!found) throw new AppError('not_found', 'not_found', '없는 저장 로그인이에요.');
    try {
      await clearCookies(user.id, found.botId, found.origin);
    } catch (e) {
      if (e instanceof AppError) throw e;
      console.error('로그인 쿠키 지우기 실패:', (e as Error).name);
      throw new AppError(
        'conflict',
        'cookies_not_cleared',
        '봇 브라우저의 로그인 상태를 지우지 못했어요. 잠시 뒤 다시 해 주세요.',
      );
    }
    if (!logins.remove(found.id)) throw new AppError('not_found', 'not_found', '없는 저장 로그인이에요.');
    return { ok: true };
  });
}
