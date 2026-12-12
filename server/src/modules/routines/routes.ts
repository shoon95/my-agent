import type { IncomingHttpHeaders } from 'node:http';
import { AppError } from '../../core/errors.ts';
import { type Router, readBody, readJson, sendJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import type { BotRegistry } from '../bots/registry.ts';
import type { Routine, RoutineScheduler, RoutineStore } from './store.ts';
import { type HookReply, MAX_HOOK_BODY } from './webhook.ts';

/** 루틴 경로. now는 루틴이 쓰는 시계, hookUrl은 공개 id로 웹훅 주소를 만든다. receive는 웹훅 하나를 처리한다. */
export function registerRoutineRoutes(
  router: Router<User>,
  deps: {
    scope: (user: User) => { bots: BotRegistry; routines: RoutineStore };
    scheduler: RoutineScheduler;
    now: () => number;
    hookUrl: (hookId: string) => string;
    receive: (hookId: string, headers: IncomingHttpHeaders, body: Buffer) => HookReply;
  },
) {
  const { scope, scheduler, now, hookUrl } = deps;
  /** 웹훅 루틴이면 주소를 붙인다. 비밀은 넣지 않는다. */
  const view = (r: Routine) => ({
    ...r,
    webhook: r.webhook && { ...r.webhook, hookUrl: hookUrl(r.webhook.hookId) },
  });
  /** 서명 비밀을 새로 만들어 주소와 함께 한 번만 보여 준다. */
  const issue = (routines: RoutineStore, r: Routine) => ({
    hookUrl: hookUrl((r.webhook as { hookId: string }).hookId),
    secret: routines.newHookSecret(r.id, now()),
  });

  /** 이 회원의 루틴. botId로 거를 수 있다. 비서의 기본 살피기 루틴은 보이지 않는다(RoutineStore). */
  router.get('/v1/routines', ({ url, user }) => ({
    routines: scope(user)
      .routines.list(url.searchParams.get('botId') ?? undefined)
      .map(view),
  }));

  /**
   * 새 루틴 {botId, name, instruction, schedule, quiet?, enabled?, endAt?} 또는 웹훅 루틴 {trigger: 'webhook', filter?}.
   * 웹훅 루틴이면 응답의 webhook {hookUrl, secret}에 서명 비밀을 이번 한 번만 준다.
   */
  router.post('/v1/routines', async ({ req, user }) => {
    const body = await readJson<{ botId?: unknown } | null>(req);
    const botId = body && typeof body === 'object' ? body.botId : undefined;
    const { bots, routines } = scope(user);
    if (typeof botId !== 'string') throw new AppError('invalid', 'bad_routine', '봇(botId)을 정해 주세요.');
    if (!bots.get(botId)) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    const r = routines.create(botId, body, now());
    return { routine: view(r), ...(r.webhook && { webhook: issue(routines, r) }) };
  });

  /** 준 항목만 바꾼다. 일정 루틴을 웹훅으로 바꾸면 그때 한 번 webhook {hookUrl, secret}을 준다. */
  router.patch('/v1/routines/:id', async ({ req, params, user }) => {
    const { routines } = scope(user);
    const before = routines.get(Number(params.id));
    const r = routines.update(Number(params.id), await readJson(req), now());
    return { routine: view(r), ...(r.webhook && !before?.webhook && { webhook: issue(routines, r) }) };
  });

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

  /** 지금 한 번 돌린다. 일정은 그대로다. 돌고 있는 실행이 있으면 409. 비서의 기본 살피기 루틴은 없는 루틴(404)이다. */
  router.post('/v1/routines/:id/run', ({ params, user }) => {
    if (!scope(user).routines.get(Number(params.id)))
      throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
    return { run: scheduler.runNow(user.id, Number(params.id)) };
  });

  /** 웹훅 서명 비밀을 다시 만든다. 새 비밀은 이번 한 번만 보이고 예전 비밀은 바로 거절된다. 웹훅 루틴이 아니면 409. */
  router.post('/v1/routines/:id/webhook/secret', ({ params, user }) => {
    const { routines } = scope(user);
    const r = routines.get(Number(params.id));
    if (!r) throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
    if (!r.webhook) throw new AppError('conflict', 'not_webhook', '웹훅 루틴이 아니에요.');
    return { webhook: issue(routines, r) };
  });

  /** 최근 웹훅 수신 기록(새것부터 50개까지) */
  router.get('/v1/routines/:id/webhook/deliveries', ({ params, user }) => {
    const deliveries = scope(user).routines.deliveries(Number(params.id));
    if (!deliveries) throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
    return { deliveries };
  });

  /** 바깥 서비스가 보내는 웹훅. 회원 로그인 없이 열고 서명으로 확인한다(webhook.ts). */
  router.publicPost('/v1/hooks/:hookId', async ({ req, res, params }) => {
    const body = await readBody(req, MAX_HOOK_BODY);
    const reply = deps.receive(params.hookId as string, req.headers, body);
    sendJson(res, reply.status, reply.body);
  });
}
