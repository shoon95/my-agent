import type { Config } from '../../infra/config.ts';
import type { Db } from '../../infra/db.ts';
import { clientAddress, type Router, readJson } from '../../infra/http/router.ts';
import { ensureAssistantChecks, RoutineStore, seedExampleRoutines } from '../routines/store.ts';
import { type Accounts, isAdmin, sessionHash, type User } from './service.ts';

/** 회원 경로: 가입, 로그인, 로그아웃, 내 정보. closeSession은 로그아웃한 세션의 이벤트 채널을 닫는다. */
export function registerAccountRoutes(
  router: Router<User>,
  deps: {
    accounts: Accounts;
    db: Db;
    config: Pick<Config, 'timezone' | 'trustedProxies' | 'adminUserIds'>;
    now: () => number;
    closeSession: (authorization: string | undefined) => void;
  },
) {
  const { accounts, db, config, now, closeSession } = deps;

  /** 가입. 서버의 가입 코드가 맞아야 한다. 가입하면 바로 이 기기의 세션 토큰을 준다. */
  router.publicPost('/v1/auth/signup', async ({ req }) => {
    const result = await accounts.signup(await readJson(req));
    // 가입이 끝난 뒤 비서의 기본 살피기 루틴(켜짐)과 꺼 둔 예시 루틴을 만든다. 만들다 실패해도 가입은 그대로 성공한다.
    try {
      ensureAssistantChecks(db, now(), config.timezone, result.user.id);
      seedExampleRoutines(new RoutineStore(db, result.user.id, config.timezone), now());
    } catch (e) {
      console.error('예시 루틴을 만들지 못했어요:', (e as Error).message);
    }
    return result;
  });
  router.publicPost('/v1/auth/login', async ({ req }) =>
    accounts.login(
      await readJson(req),
      clientAddress(req.socket.remoteAddress, req.headers['x-forwarded-for'], config.trustedProxies),
    ),
  );
  /** 이 기기만 로그아웃한다. 다른 기기 세션은 그대로다. */
  router.post('/v1/auth/logout', ({ req }) => {
    accounts.logout(req.headers.authorization);
    // 이 기기 세션으로 열린 이벤트 채널도 바로 닫는다. 로그아웃한 뒤에 대화가 계속 흘러가지 않게 한다.
    closeSession(req.headers.authorization);
    return { ok: true };
  });
  /** 내 정보와 로그인한 기기들. 지금 요청한 기기의 세션에는 current: true가 붙는다. admin은 관리자(ADMIN_USER_IDS)인지. */
  router.get('/v1/me', ({ req, user }) => ({
    user,
    admin: isAdmin(user, config.adminUserIds),
    sessions: accounts.sessions(user.id, sessionHash(req.headers.authorization)),
  }));
}
