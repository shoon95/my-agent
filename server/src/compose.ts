import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { type AgentRunner, SdkRunner } from './adapters/claude/runner.ts';
import { AppError, UnknownBotError } from './core/errors.ts';
import type { ChatEvent } from './core/events.ts';
import type { Config } from './infra/config.ts';
import { type Db, schemaVersion } from './infra/db.ts';
import { clientAddress, openSse, Router, readJson } from './infra/http/router.ts';
import { Accounts, sessionHash, type User } from './modules/accounts/service.ts';
import { APPROVAL_STATUSES, ApprovalService, type ApprovalStatus } from './modules/approvals/service.ts';
import { type BotInput, BotRegistry } from './modules/bots/registry.ts';
import { ASSISTANT_ID, ChatService } from './modules/chat/service.ts';
import { EventHub } from './modules/events/hub.ts';
import { MemoryService } from './modules/memory/service.ts';
import { Store } from './modules/messages/store.ts';
import { type FetchLike, isExpoPushToken, PushSender, PushTokens, pushFor } from './modules/push/service.ts';
import { RoutineScheduler, RoutineStore, seedExampleRoutines } from './modules/routines/store.ts';
import { routineToolKit } from './modules/routines/tools.ts';
import { RunStore } from './modules/runs/store.ts';
import { getSettings, updateSettings } from './modules/settings/service.ts';
import { type TaskStatus, TaskStore } from './modules/tasks/store.ts';

/** 한 회원의 기록·기억·봇·할 일·대화·이벤트. 회원마다 따로 만들고, 봇별 차례와 이벤트 통로를 지키려고 다시 쓴다. */
export type Scope = {
  store: Store;
  memory: MemoryService;
  bots: BotRegistry;
  tasks: TaskStore;
  runs: RunStore;
  approvals: ApprovalService;
  events: EventHub;
  chat: ChatService;
  routines: RoutineStore;
};

export type App = {
  server: Server;
  router: Router<User>;
  db: Db;
  accounts: Accounts;
  /** 회원의 기기로 푸시 알림을 보낸다(먼저 말 걸기 같은 다른 기능도 쓴다). */
  push: PushSender;
  scope: (user: User) => Scope;
  /** 루틴 스케줄러. index.ts가 listen할 때 start, 끌 때 stop한다. */
  routines: RoutineScheduler;
  /** 열린 이벤트 채널을 모두 닫는다(서버를 멈출 때). */
  closeEvents: () => void;
};

const MAX_MESSAGE_CHARS = 20_000;

/**
 * 대화 이벤트를 SSE 이벤트 이름과 데이터로 바꾼다. 이름은 항상 e.type이다.
 * - 대화 요청(POST) 응답: user·done → Message, error → { message }, task → Task, run → Run, approval → Approval,
 *   text·tool → 이벤트 그대로.
 * - 이벤트 채널(ids를 줄 때): { botId, runId, ...type을 뺀 이벤트 필드 }.
 *   예: user·done → { botId, runId, message: Message }, run → { botId, runId, run: Run }, text → { botId, runId, text }.
 */
export function toSse(e: ChatEvent, ids?: { botId: string; runId: number }): { name: string; data: unknown } {
  if (ids) {
    const { type, ...fields } = e;
    return { name: type, data: { ...ids, ...fields } };
  }
  if (e.type === 'user' || e.type === 'done') return { name: e.type, data: e.message };
  if (e.type === 'error') return { name: e.type, data: { message: e.message } };
  if (e.type === 'task') return { name: e.type, data: e.task };
  if (e.type === 'run') return { name: e.type, data: e.run };
  if (e.type === 'approval') return { name: e.type, data: e.approval };
  return { name: e.type, data: e };
}

/**
 * 라우트를 등록한 HTTP 서버를 만든다(아직 listen하지 않는다). pingMs는 이벤트 채널의 연결 유지 간격(기본 25초).
 * pushFetch를 주면 Expo 대신 그 함수로 푸시를 보낸다(테스트용). now를 주면 루틴이 그 시계를 쓴다(테스트용).
 */
export function createApp(
  config: Config,
  db: Db,
  runner: AgentRunner = new SdkRunner(),
  opts: { pingMs?: number; pushFetch?: FetchLike; now?: () => number } = {},
): App {
  const pingMs = opts.pingMs ?? 25_000;
  const now = opts.now ?? Date.now;
  const startedAt = Date.now();
  const accounts = new Accounts(db, config.signupCode);
  const router = new Router<User>((header) => accounts.authenticate(header), config.corsOrigins);
  const pushTokens = new PushTokens(db);
  const push = new PushSender(pushTokens, { fetch: opts.pushFetch, accessToken: config.expoAccessToken });
  /** 세션(토큰 해시)별로 열린 이벤트 채널. 로그아웃하면 그 세션의 채널을 닫는다. */
  const channels = new Map<string, Set<ServerResponse>>();
  // 봇이 파일을 만들 일이 생겨도 이 폴더 밖으로 나가지 않게 회원마다 작업 폴더를 따로 둔다.
  const workspaceRoot = config.dataDir === ':memory:' ? null : path.join(config.dataDir, 'workspace');
  // 서버가 꺼지는 등으로 끝나지 못한 일은 모두 실패로 정리한다.
  new TaskStore(db, 0).failStale();
  new RunStore(db, 0).failStale();
  new ApprovalService(db, 0).expireStale();

  const scopes = new Map<number, Scope>();
  function scope(user: User): Scope {
    const cached = scopes.get(user.id);
    if (cached) return cached;
    const cwd = workspaceRoot ? path.join(workspaceRoot, String(user.id)) : process.cwd();
    if (workspaceRoot) fs.mkdirSync(cwd, { recursive: true });
    const store = new Store(db, user.id);
    const memory = new MemoryService(db, store, runner, { model: config.lightModel, cwd });
    const bots = new BotRegistry(db, user.id, { mainModel: config.mainModel });
    const tasks = new TaskStore(db, user.id);
    const runs = new RunStore(db, user.id);
    const approvals = new ApprovalService(db, user.id);
    const events = new EventHub();
    const routines = new RoutineStore(db, user.id, config.timezone);
    const chat = new ChatService(store, runner, {
      model: config.mainModel,
      cwd,
      userName: user.name,
      timezone: config.timezone,
      memoryBlock: () => memory.promptBlock(),
      onReply: (userText, replyText) => void memory.learn(userText, replyText),
      bots,
      tasks,
      runs,
      approvals,
      // 봇이 대화로 이 회원의 루틴을 보고 만들고 바꾸고 지울 수 있다(보기 말고는 매번 승인).
      toolKit: (run) => routineToolKit({ store: routines, timeZone: config.timezone, ...run }),
      lightModel: config.lightModel,
      maxConcurrentRuns: config.maxConcurrentRuns,
      onEvent: (botId, runId, e) => {
        const { name, data } = toSse(e, { botId, runId });
        events.publish(name, data);
        // 푸시는 기다리지 않는다. 보내다 실패해도 대화는 그대로 이어진다. 글 조각(text·tool)은 알림과 상관없다.
        if (e.type === 'text' || e.type === 'tool') return;
        const actor = e.type === 'approval' ? e.approval.botId : botId;
        const msg = pushFor(e, {
          botName: bots.get(actor)?.name ?? actor,
          connected: events.listenerCount > 0,
          botId,
          runId,
        });
        if (msg) void push.notify(user.id, msg);
      },
    });
    const s = { store, memory, bots, tasks, runs, approvals, events, chat, routines };
    scopes.set(user.id, s);
    return s;
  }

  /** 봇 대화를 SSE로 흘려보낸다. 이벤트: user → run → text·tool·task → done 또는 error → run. */
  async function streamChat(
    req: Parameters<typeof readJson>[0],
    res: Parameters<typeof openSse>[0],
    user: User,
    botId: string,
  ) {
    const { chat } = scope(user);
    try {
      chat.bot(botId);
    } catch (e) {
      if (e instanceof UnknownBotError) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
      throw e;
    }
    const body = await readJson<{ text?: unknown } | null>(req);
    const text = body && typeof body === 'object' && typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new AppError('invalid', 'empty', '보낼 내용이 없어요.');
    if (text.length > MAX_MESSAGE_CHARS) throw new AppError('invalid', 'too_long', '메시지가 너무 길어요.');
    const send = openSse(res);
    // 앱 연결이 끊겨도 답은 끝까지 만들어 기록한다(send가 false를 돌려줄 뿐).
    await chat.send(
      text,
      (e) => {
        const { name, data } = toSse(e);
        send(name, data);
      },
      botId,
    );
    res.end();
  }

  function listMessages(url: URL, user: User, botId: string) {
    const { limit, before } = pageParams(url);
    return { messages: scope(user).store.listMessages(botId, limit, before) };
  }

  const scheduler = new RoutineScheduler(db, {
    timeZone: config.timezone,
    now,
    dailyRunLimit: config.routineDailyRunLimit,
    chat: (userId) => {
      const u = accounts.user(userId);
      return u && scope(u).chat;
    },
  });
  scheduler.failStale();

  // 배포 상태 확인용. 인증 없이 열려 있으니 민감한 정보는 넣지 않는다.
  router.publicGet('/health', () => ({ ok: true }));

  // --- 회원
  /** 가입. 서버의 가입 코드가 맞아야 한다. 가입하면 바로 이 기기의 세션 토큰을 준다. */
  router.publicPost('/v1/auth/signup', async ({ req }) => {
    const result = await accounts.signup(await readJson(req));
    // 가입이 끝난 뒤 꺼 둔 예시 루틴을 만든다. 만들다 실패해도 가입은 그대로 성공한다.
    try {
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
    const key = channelKey(req.headers.authorization);
    for (const res of channels.get(key) ?? []) res.end();
    channels.delete(key);
    return { ok: true };
  });
  /** 이 기기(세션)의 Expo 푸시 토큰을 등록한다. 세션마다 하나라 새로 등록하면 예전 것은 바뀐다. */
  router.put('/v1/push-token', async ({ req, user }) => {
    const body = await readJson<{ token?: unknown } | null>(req);
    const token = body && typeof body === 'object' ? body.token : undefined;
    if (!isExpoPushToken(token))
      throw new AppError('invalid', 'bad_push_token', 'Expo 푸시 토큰 형식이 아니에요.');
    pushTokens.register(user.id, sessionHash(req.headers.authorization) as string, token);
    return { ok: true };
  });
  /** 이 기기의 푸시 알림을 끈다. */
  router.delete('/v1/push-token', ({ req }) => {
    const hash = sessionHash(req.headers.authorization);
    if (hash) pushTokens.unregister(hash);
    return { ok: true };
  });
  router.get('/v1/me', ({ user }) => ({ user, sessions: accounts.sessions(user.id) }));

  /** 회원 설정 {quietStart, quietEnd, dailyProactiveMax}. 저장한 적이 없으면 기본값이다. */
  router.get('/v1/settings', ({ user }) => ({ settings: getSettings(db, user.id) }));
  /** 준 항목만 바꾼다. 틀리면 400 bad_settings. */
  router.patch('/v1/settings', async ({ req, user }) => ({
    settings: updateSettings(db, user.id, await readJson(req)),
  }));

  router.get('/v1/status', () => ({
    ok: true,
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    schemaVersion: schemaVersion(db),
  }));

  // --- 대화
  /** 비서에게 메시지를 보낸다(/v1/bots/assistant/chat과 같다). */
  router.post('/v1/chat', ({ req, res, user }) => streamChat(req, res, user, ASSISTANT_ID));
  router.get('/v1/messages', ({ url, user }) => listMessages(url, user, ASSISTANT_ID));

  /**
   * 이 회원의 실시간 이벤트(모든 봇의 대화 이벤트). 기기마다 한 연결을 열어 둔다.
   * Last-Event-ID로 다시 연결하면 놓친 이벤트를 먼저 보낸다. 놓친 것을 다 줄 수 없으면 reset을 보낸다
   * (앱은 메시지와 /v1/runs를 다시 읽는다).
   */
  router.get('/v1/events', ({ req, res, user }) => {
    const { events } = scope(user);
    const send = openSse(res);
    const key = channelKey(req.headers.authorization);
    const open = channels.get(key) ?? new Set<ServerResponse>();
    channels.set(key, open.add(res));
    res.write('retry: 3000\n\n');
    const header = req.headers['last-event-id'];
    const sub = events.subscribe(typeof header === 'string' && header ? header : undefined, (e) =>
      send(e.type, e.data, e.id),
    );
    if (sub.replay === 'reset') send('reset', {}, events.lastId);
    else for (const e of sub.replay) send(e.type, e.data, e.id);
    const ping = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
    }, pingMs);
    res.on('close', () => {
      clearInterval(ping);
      sub.unsubscribe();
      open.delete(res);
      if (!open.size && channels.get(key) === open) channels.delete(key);
    });
  });

  /** 기다리거나 도는 대화 실행(오래된 것부터) */
  router.get('/v1/runs', ({ user }) => ({ runs: scope(user).runs.listActive() }));

  // --- 봇
  router.get('/v1/bots', ({ user }) => ({ bots: scope(user).bots.list() }));

  /** 새 봇. 만들면 봇이 먼저 무슨 일을 맡을지 묻는 첫 메시지를 남긴다(온보딩). */
  router.post('/v1/bots', async ({ req, user }) => {
    const { bots, store } = scope(user);
    const bot = bots.create(await readJson<BotInput & { id?: string }>(req));
    store.addMessage(
      'assistant',
      `안녕하세요, ${bot.name}이에요. "${bot.description}" 일을 맡을게요.\n` +
        '자주 맡기실 일, 결과를 받고 싶은 형식, 꼭 지켜야 할 점을 알려 주시면 그대로 기억해 둘게요.',
      bot.id,
    );
    return { bot };
  });

  router.patch('/v1/bots/:id', async ({ req, params, user }) => ({
    bot: scope(user).bots.update(params.id, await readJson<BotInput>(req)),
  }));

  router.post('/v1/bots/:id/chat', ({ req, res, params, user }) => streamChat(req, res, user, params.id));
  router.get('/v1/bots/:id/messages', ({ url, params, user }) => {
    if (!scope(user).bots.get(params.id)) throw new AppError('not_found', 'not_found', '없는 봇이에요.');
    return listMessages(url, user, params.id);
  });

  // --- 할 일
  /** 봇에게 맡긴 일. status로 거를 수 있다(running, waiting_approval, done, failed). */
  router.get('/v1/tasks', ({ url, user }) => {
    const status = url.searchParams.get('status') as TaskStatus | null;
    return {
      tasks: scope(user).tasks.list({ status: status ?? undefined, limit: pageParams(url).limit }),
    };
  });

  // --- 승인
  /** 봇이 도구를 쓰기 전에 받는 승인 요청. status로 거를 수 있다(pending, approved, denied, expired). */
  router.get('/v1/approvals', ({ url, user }) => {
    const status = url.searchParams.get('status');
    if (status !== null && !(APPROVAL_STATUSES as readonly string[]).includes(status))
      throw new AppError('invalid', 'bad_status', `status는 ${APPROVAL_STATUSES.join(', ')} 중 하나예요.`);
    return {
      approvals: scope(user).approvals.list({
        status: (status as ApprovalStatus | null) ?? undefined,
        limit: pageParams(url).limit,
      }),
    };
  });

  /** 승인 요청에 답한다. 기다리던 봇은 승인이면 도구를 쓰고, 거절이면 다른 방법을 찾는다. */
  router.post('/v1/approvals/:id', async ({ req, params, user }) => {
    const body = await readJson<{ decision?: unknown } | null>(req);
    const decision = body && typeof body === 'object' ? body.decision : undefined;
    if (decision !== 'approve' && decision !== 'deny')
      throw new AppError('invalid', 'bad_decision', "decision은 'approve' 또는 'deny'예요.");
    const approval = scope(user).approvals.decide(Number(params.id), decision === 'approve');
    if (!approval) throw new AppError('not_found', 'not_found', '없는 승인 요청이에요.');
    return { approval };
  });

  // --- 루틴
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

  // --- 사용량, 기억
  /** 오늘·이번 달 사용량(설정 시간대 TZ_NAME 기준). 구독으로 쓰면 costUsd는 API 요금으로 환산한 값이다. */
  router.get('/v1/usage', ({ user }) => {
    const { store } = scope(user);
    const { day, month } = periodStarts(Date.now(), config.timezone);
    return { today: store.usageSince(day), month: store.usageSince(month) };
  });

  /** 비서가 기억하는 사실. 앱에서 보고 지울 수 있다. */
  router.get('/v1/memory', ({ user }) => ({ memories: scope(user).memory.list() }));

  router.delete('/v1/memory/:id', ({ params, user }) => {
    if (!scope(user).memory.remove(Number(params.id))) {
      throw new AppError('not_found', 'not_found', '없는 기억이에요.');
    }
    return { ok: true };
  });

  const server = createServer(router.handle);
  /** 열린 이벤트 채널을 모두 닫는다. 끝나지 않는 연결이라 서버를 멈출 때 먼저 닫아야 한다. */
  const closeEvents = () => {
    for (const open of channels.values()) for (const res of open) res.end();
    channels.clear();
  };
  return { server, router, db, accounts, push, scope, routines: scheduler, closeEvents };
}

/** 목록 쿼리: limit은 1~200 정수(기본 50), before는 양의 정수일 때만 쓴다. */
export function pageParams(url: URL): { limit: number; before?: number } {
  const raw = Math.trunc(Number(url.searchParams.get('limit') ?? 50));
  const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const b = Math.trunc(Number(url.searchParams.get('before')));
  return { limit, before: Number.isFinite(b) && b > 0 ? b : undefined };
}

/** 주어진 시간대에서 오늘 0시와 이번 달 1일 0시(밀리초). 서버 OS 시간대(Docker는 보통 UTC)와 상관없다. */
export function periodStarts(now: number, timeZone: string): { day: number; month: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  // 그 시간대의 지금 시각을 UTC처럼 읽은 값과 실제 시각의 차이가 시간대 오프셋이다.
  const asUtc = Date.UTC(
    +parts.year,
    +parts.month - 1,
    +parts.day,
    +parts.hour,
    +parts.minute,
    +parts.second,
  );
  const offset = asUtc - Math.floor(now / 1000) * 1000;
  return {
    day: Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset,
    month: Date.UTC(+parts.year, +parts.month - 1, 1) - offset,
  };
}

/** 이벤트 채널을 세션별로 묶는 키. 토큰 원문을 들고 있지 않게 해시를 쓴다. */
function channelKey(header: string | undefined): string {
  return createHash('sha256')
    .update(header ?? '')
    .digest('hex');
}
