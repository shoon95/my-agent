import { AppError } from '../../core/errors.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { BotRegistry } from '../bots/registry.ts';
import type { RoutineScheduler, RoutineStore } from './store.ts';

/** 루틴 경로. now는 루틴이 쓰는 시계다. */
export function registerRoutineRoutes(
  router: Router<User>,
  deps: {
    scope: (user: User) => { bots: BotRegistry; routines: RoutineStore };
    scheduler: RoutineScheduler;
    now: () => number;
  },
) {
  const { scope, scheduler, now } = deps;

  /** 이 회원의 루틴. botId로 거를 수 있다. */
  router.get('/v1/routines', ({ url, user }) => ({
    routines: scope(user).routines.list(url.searchParams.get('botId') ?? undefined),
  }));

  /** 새 루틴 {botId, name, instruction, schedule, quiet?, enabled?, endAt?}. 다음 때를 바로 정한다. */
  router.post('/v1/routines', async ({ req, user }) => {
    const body = await readJson<{ botId?: unknown } | null>(req);
    const botId = body && typeof body === 'object' ? body.botId : undefined;
    const { bots, routines } = scope(user);
    if (typeof botId !== 'string') throw new AppError('invalid', 'bad_routine', '봇(botId)을 정해 주세요.');
    if (!bots.get(botId)) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    return { routine: routines.create(botId, body, now()) };
  });

  router.patch('/v1/routines/:id', async ({ req, params, user }) => ({
    routine: scope(user).routines.update(Number(params.id), await readJson(req), now()),
  }));

  router.delete('/v1/routines/:id', ({ params, user }) => {
    if (!scope(user).routines.remove(Number(params.id)))
      throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
    return { ok: true };
  });

  /** 최근 실행 기록(새것부터 20개까지) */
  router.get('/v1/routines/:id/runs', ({ params, user }) => {
    const runs = scope(user).routines.history(Number(params.id));
    if (!runs) throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
    return { runs };
  });

  /** 지금 한 번 돌린다. 일정은 그대로다. 돌고 있는 실행이 있으면 409. */
  router.post('/v1/routines/:id/run', ({ params, user }) => ({
    run: scheduler.runNow(user.id, Number(params.id)),
  }));
}
