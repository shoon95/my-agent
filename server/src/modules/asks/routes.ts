import { AppError } from '../../core/errors.ts';
import { pageParams } from '../../infra/http/params.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import { type AnswerDeps, answerAsk } from './service.ts';
import { ASK_STATUSES, type AskStatus } from './store.ts';

/** 묻기 카드 목록·답하기 경로 */
export function registerAskRoutes(router: Router<User>, deps: { scope: (user: User) => AnswerDeps }) {
  const { scope } = deps;

  /** 봇이 보낸 묻기 카드. status(pending, answered, expired)와 botId로 거를 수 있다. */
  router.get('/v1/asks', ({ url, user }) => {
    const status = url.searchParams.get('status');
    if (status !== null && !(ASK_STATUSES as readonly string[]).includes(status))
      throw new AppError('invalid', 'bad_status', `status는 ${ASK_STATUSES.join(', ')} 중 하나예요.`);
    return {
      asks: scope(user).asks.list({
        status: (status as AskStatus | null) ?? undefined,
        botId: url.searchParams.get('botId') ?? undefined,
        limit: pageParams(url).limit,
      }),
    };
  });

  /** 카드에 답한다: { choice: 고른 버튼 번호(0부터) }. 봇은 그 답을 사용자 메시지로 받아 이어서 일한다. */
  router.post('/v1/asks/:id', async ({ req, params, user }) => {
    const body = await readJson<{ choice?: unknown } | null>(req);
    const ask = answerAsk(
      scope(user),
      Number(params.id),
      body && typeof body === 'object' ? body.choice : undefined,
    );
    if (!ask) throw new AppError('not_found', 'not_found', '없는 묻기 카드예요.');
    return { ask };
  });
}
