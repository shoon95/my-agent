import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { BotRegistry } from '../bots/registry.ts';
import type { Store } from '../messages/store.ts';
import type { RoutineStore } from '../routines/store.ts';
import type { Vault } from '../vault/service.ts';
import { createPrBot } from './template.ts';
import { GITHUB_TOKEN_SECRET } from './tools.ts';

const MAX_TOKEN = 255;

/** GitHub 토큰(보관함)과 PR 정리 봇 템플릿 경로. 응답에 토큰 값은 없다(긴 값이면 끝 4자 힌트만). */
export function registerGithubRoutes(
  router: Router<User>,
  deps: {
    scope: (user: User) => { bots: BotRegistry; routines: RoutineStore; store: Store };
    vault: Vault;
    now: () => number;
  },
) {
  const { scope, vault, now } = deps;
  const info = (user: User) => {
    const i = vault.info(user.id, GITHUB_TOKEN_SECRET);
    return { token: { set: !!i, hint: i?.hint ?? null } };
  };

  router.get('/v1/github', ({ user }) => info(user));

  /** {token}. 비공개 저장소를 읽을 읽기 권한 토큰. SECRETS_KEY가 없으면 503 secrets_unavailable. */
  router.put('/v1/github/token', async ({ req, user }) => {
    const body = await readJson<{ token?: unknown } | null>(req);
    const token = body && typeof body === 'object' ? body.token : undefined;
    if (typeof token !== 'string' || !token || token.length > MAX_TOKEN || /\s/.test(token))
      throw new AppError('invalid', 'bad_token', `토큰은 공백 없는 ${MAX_TOKEN}자 이하 글이에요.`);
    vault.put(user.id, GITHUB_TOKEN_SECRET, token, now());
    return info(user);
  });

  router.delete('/v1/github/token', ({ user }) => {
    vault.remove(user.id, GITHUB_TOKEN_SECRET);
    return info(user);
  });

  /** PR 정리 봇과 꺼 둔 루틴 두 개(아침 예약, PR 웹훅)를 만든다. 이미 있으면 409. */
  router.post('/v1/bot-templates/pr-digest', ({ user }) => createPrBot(scope(user), now()));
}
