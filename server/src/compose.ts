import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { type AgentRunner, SdkRunner } from './adapters/claude/runner.ts';
import type { GithubFetch } from './adapters/github/client.ts';
import type { McpFetch } from './adapters/mcp/client.ts';
import type { Config } from './infra/config.ts';
import type { Db } from './infra/db.ts';
import { Router } from './infra/http/router.ts';
import { SseChannels } from './infra/http/sse.ts';
import { registerAccountRoutes } from './modules/accounts/routes.ts';
import { Accounts, type User } from './modules/accounts/service.ts';
import { registerApprovalRoutes } from './modules/approvals/routes.ts';
import { ApprovalService } from './modules/approvals/service.ts';
import { registerAskRoutes } from './modules/asks/routes.ts';
import { type Ask, AskStore } from './modules/asks/store.ts';
import { askToolKit } from './modules/asks/tools.ts';
import { BotRegistry } from './modules/bots/registry.ts';
import { registerBotRoutes } from './modules/bots/routes.ts';
import { HandoffService, handoffPush } from './modules/browser/handoff.ts';
import { BrowserManager } from './modules/browser/manager.ts';
import { UrlGuard } from './modules/browser/proxy.ts';
import { registerBrowserRoutes } from './modules/browser/routes.ts';
import { browserToolKit } from './modules/browser/tools.ts';
import { registerChatRoutes } from './modules/chat/routes.ts';
import { ChatService } from './modules/chat/service.ts';
import { toSse } from './modules/chat/sse.ts';
import type { Lookup } from './modules/connections/address.ts';
import { connectionKit } from './modules/connections/kit.ts';
import { autoRead, googleNews, upcomingEvents } from './modules/connections/news.ts';
import { PendingLogins } from './modules/connections/oauth.ts';
import { registerConnectionRoutes } from './modules/connections/routes.ts';
import { ConnectionStore } from './modules/connections/store.ts';
import { EventHub } from './modules/events/hub.ts';
import { registerEventRoutes } from './modules/events/routes.ts';
import { registerGithubRoutes } from './modules/github/routes.ts';
import { GITHUB_TOKEN_SECRET, githubToolKit } from './modules/github/tools.ts';
import { registerJobRoutes } from './modules/jobs/routes.ts';
import { Jobs } from './modules/jobs/service.ts';
import { jobToolKit } from './modules/jobs/tools.ts';
import { registerLoginRoutes } from './modules/logins/routes.ts';
import { LoginService, loginPush } from './modules/logins/service.ts';
import { registerMemoryRoutes } from './modules/memory/routes.ts';
import { MemoryService } from './modules/memory/service.ts';
import { Store } from './modules/messages/store.ts';
import { registerProjectRoutes } from './modules/projects/routes.ts';
import { ProjectStore } from './modules/projects/store.ts';
import { registerPushRoutes } from './modules/push/routes.ts';
import { type FetchLike, PushSender, PushTokens, pushFor } from './modules/push/service.ts';
import { pickByJudge } from './modules/rooms/pick.ts';
import { registerRoomRoutes } from './modules/rooms/routes.ts';
import { RoomService } from './modules/rooms/service.ts';
import { RoomStore } from './modules/rooms/store.ts';
import { judgeCheck } from './modules/routines/check.ts';
import { scheduleRevisit } from './modules/routines/revisit.ts';
import { registerRoutineRoutes } from './modules/routines/routes.ts';
import {
  ensureAssistantChecks,
  RoutineScheduler,
  RoutineStore,
  routineByHook,
} from './modules/routines/store.ts';
import { ROUTINE_TOOLS, routineToolKit, withRoutineGrants } from './modules/routines/tools.ts';
import { hookSecretName, receiveHook } from './modules/routines/webhook.ts';
import { registerRunRoutes } from './modules/runs/routes.ts';
import { RunStore } from './modules/runs/store.ts';
import { registerSettingsRoutes } from './modules/settings/routes.ts';
import { registerSkillRoutes } from './modules/skills/routes.ts';
import { SkillStore } from './modules/skills/store.ts';
import { skillBlock, skillToolKit } from './modules/skills/tools.ts';
import { registerStatusRoutes } from './modules/status/routes.ts';
import { registerTaskRoutes } from './modules/tasks/routes.ts';
import { TaskStore } from './modules/tasks/store.ts';
import { DailyLimits } from './modules/usage/limit.ts';
import { registerUsageRoutes } from './modules/usage/routes.ts';
import { Vault } from './modules/vault/service.ts';
import { registerWorkerRoutes } from './modules/workers/routes.ts';
import { Workers } from './modules/workers/service.ts';

/** 한 회원의 기록·기억·봇·할 일·대화·이벤트. 회원마다 따로 만들고, 봇별 차례와 이벤트 통로를 지키려고 다시 쓴다. */
export type Scope = {
  /** 이 회원의 작업 폴더(봇이 파일을 읽고 쓰는 곳) */
  cwd: string;
  store: Store;
  memory: MemoryService;
  bots: BotRegistry;
  tasks: TaskStore;
  runs: RunStore;
  approvals: ApprovalService;
  events: EventHub;
  chat: ChatService;
  routines: RoutineStore;
  /** 바깥 서비스 연결(MCP)과 봇별로 고른 연결 */
  connections: ConnectionStore;
  /** 봇 브라우저 로그인 요청과 사이트별 로그인 상태 */
  logins: LoginService;
  /** 봇 브라우저 넘겨받기(사람이 직접 조작) */
  handoffs: HandoffService;
  /** 단톡방(나와 여러 봇)과 방 대화 */
  rooms: RoomStore;
  roomChat: RoomService;
  /** 스킬(저장된 일하는 방법)과 봇별로 켠 스킬 */
  skills: SkillStore;
  /** 프로젝트(저장소, 규칙, 맡을 컴퓨터) */
  projects: ProjectStore;
  /** 봇이 보낸 묻기 카드(버튼 달린 질문) */
  asks: AskStore;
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
  /** 작업자(회원의 컴퓨터). index.ts가 listen할 때 start(꺼짐 확인), 끌 때 stop한다. */
  workers: Workers;
  /** 개발 작업. index.ts가 listen할 때 start(이어받기·받기 시간 확인), 끌 때 stop한다. */
  jobs: Jobs;
  /** 열린 이벤트 채널과 작업자 스트림을 모두 닫는다(서버를 멈출 때). */
  closeEvents: () => void;
  /** 열린 봇 브라우저를 모두 닫는다(서버를 멈출 때). */
  closeBrowsers: () => Promise<void>;
  /** 회원별 하루 사용 한도 */
  limits: DailyLimits;
};

/**
 * 라우트를 등록한 HTTP 서버를 만든다(아직 listen하지 않는다). pingMs는 이벤트 채널의 연결 유지 간격(기본 25초).
 * pushFetch를 주면 Expo 대신 그 함수로 푸시를 보낸다(테스트용). now를 주면 루틴·하루 한도가 그 시계를 쓴다(테스트용).
 * lookup을 주면 연결 주소를 검사할 때 DNS 대신, mcpFetch를 주면 MCP 도구 목록·로그인·Google 호출에 그 함수를 쓴다(테스트용).
 * githubFetch를 주면 PR 모아 보기 도구가 GitHub을 읽을 때 그 함수를 쓴다(테스트용).
 * browser를 주면 그 봇 브라우저 관리자를 쓴다(테스트용). 없으면 DATA_DIR/browser에 프로필을 둔다(:memory:면 브라우저 없음).
 */
export function createApp(
  config: Config,
  db: Db,
  runner: AgentRunner = new SdkRunner(),
  opts: {
    pingMs?: number;
    pushFetch?: FetchLike;
    now?: () => number;
    lookup?: Lookup;
    mcpFetch?: McpFetch;
    browser?: BrowserManager;
    githubFetch?: GithubFetch;
  } = {},
): App {
  const pingMs = opts.pingMs ?? 25_000;
  const now = opts.now ?? Date.now;
  const startedAt = Date.now();
  const accounts = new Accounts(db, config.signupCode);
  const router = new Router<User>((header) => accounts.authenticate(header), config.corsOrigins);
  const pushTokens = new PushTokens(db);
  const push = new PushSender(pushTokens, { fetch: opts.pushFetch, accessToken: config.expoAccessToken });
  const channels = new SseChannels();
  const vault = new Vault(db, config.secretsKey);
  const urlPolicy = {
    allowHttp: config.mcpAllowHttp,
    allowPrivateHosts: config.mcpAllowPrivateHosts,
    lookup: opts.lookup,
  };
  const mcpOpts = { fetch: opts.mcpFetch };
  const limits = new DailyLimits(db, { defaultUsd: config.dailyLimitUsd, timeZone: config.timezone, now });
  // 봇이 파일을 만들 일이 생겨도 이 폴더 밖으로 나가지 않게 회원마다 작업 폴더를 따로 둔다.
  const workspaceRoot = config.dataDir === ':memory:' ? null : path.join(config.dataDir, 'workspace');
  // 봇 브라우저는 처음 쓸 때 띄운다. 모든 연결은 검사 프록시를 지나 내부 주소로 가지 못한다.
  const browser =
    opts.browser ??
    (workspaceRoot
      ? new BrowserManager({
          root: path.join(config.dataDir, 'browser'),
          guard: new UrlGuard({ allowPrivateHosts: config.browserAllowPrivateHosts, lookup: opts.lookup }),
        })
      : undefined);
  // 서버가 꺼지는 등으로 끝나지 못한 일은 모두 실패로 정리한다.
  new TaskStore(db, 0).failStale();
  new RunStore(db, 0).failStale();
  new ApprovalService(db, 0).expireStale();
  new LoginService(db, 0, vault).expireStale();

  const scopes = new Map<number, Scope>();
  function scope(user: User): Scope {
    const cached = scopes.get(user.id);
    if (cached) return cached;
    const cwd = workspaceRoot ? path.join(workspaceRoot, String(user.id)) : process.cwd();
    if (workspaceRoot) fs.mkdirSync(cwd, { recursive: true });
    const wake = () => scheduler.wake(user.id);
    const store = new Store(db, user.id, wake);
    const memory = new MemoryService(db, store, runner, { model: config.lightModel, cwd });
    const connections = new ConnectionStore(db, user.id, vault, urlPolicy, mcpOpts, config.google);
    // 봇 도구 설정에 연결 도구(mcp__c<id>__<도구>)를 적을 수 있다. 단계 규칙은 받아 둔 도구 목록의 힌트를 따른다.
    const bots = new BotRegistry(db, user.id, {
      mainModel: config.mainModel,
      extraRule: (name) => connections.toolRule(name),
    });
    const tasks = new TaskStore(db, user.id, wake);
    const runs = new RunStore(db, user.id);
    const approvals = new ApprovalService(db, user.id, { wake });
    const events = new EventHub();
    // 로그인 요청·멈춤을 이벤트 채널로 알리고(값 없이), 요청이 생기거나 멈추면 푸시도 보낸다.
    const logins = new LoginService(db, user.id, vault, {
      notify: (e) => {
        const botId = e.type === 'login_request' ? e.request.botId : e.login.botId;
        const runId = e.type === 'login_request' ? e.request.runId : null;
        const { type, ...fields } = e;
        events.publish(type, { botId, runId, ...fields });
        const msg = loginPush(e, bots.get(botId)?.name ?? botId);
        if (msg) void push.notify(user.id, msg);
      },
    });
    // 넘겨받기 요청·상태를 이벤트 채널로 알리고, 요청이 생기면 푸시도 보낸다.
    const handoffs = new HandoffService({
      notify: (e) => {
        const { botId, runId } = e.handoff;
        events.publish(e.type, { botId, runId, handoff: e.handoff });
        const msg = handoffPush(e, bots.get(botId)?.name ?? botId);
        if (msg) void push.notify(user.id, msg);
      },
    });
    const routines = new RoutineStore(db, user.id, config.timezone, vault);
    const skills = new SkillStore(db, user.id, (id) => bots.get(id) !== undefined);
    const projects = new ProjectStore(db, user.id);
    const asks = new AskStore(db, user.id);
    // 묻기 카드를 만들거나 답하면 이벤트 채널로 알린다. 새 카드는 푸시도 보낸다.
    const publishAsk = (ask: Ask) => events.publish('ask', { botId: ask.botId, ask });
    // GitHub 토큰은 도구를 부를 때마다 보관함에서 푼다. 풀 수 없으면(키 없음·키 바뀜) 인증 없이 읽는다.
    const githubToken = () => {
      if (!vault.info(user.id, GITHUB_TOKEN_SECRET)) return {};
      try {
        return { token: vault.reveal(user.id, GITHUB_TOKEN_SECRET) };
      } catch {
        return { broken: true };
      }
    };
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
      // 다시 보기는 비서와의 개인 대화에서만 열고, 예약 만들기와 같은 권한을 적용한다.
      toolKit: (run) =>
        routineToolKit({
          store: routines,
          timeZone: config.timezone,
          ...run,
          revisit:
            run.directChat && run.botId === 'assistant'
              ? (at, topic) => scheduleRevisit(db, user.id, at, topic, now())
              : undefined,
        }),
      // 봇에게 켠 스킬을 보고 읽고(바로), 새 방법을 저장한다(매번 승인). 켠 스킬 목록은 프롬프트에 넣는다.
      // 개발 작업: 프로젝트의 컴퓨터에 작업을 맡기고(매번 승인) 상태를 본다. 개발자 봇은 기본으로 쓴다.
      // GitHub PR 모아 보기(읽기만). 봇 설정에 적은 봇만 쓰고, 등록한 프로젝트의 GitHub 저장소만 읽는다.
      // 묻기 카드: 버튼 달린 질문을 보낸다(바로, 예약 실행에서도). 답은 /v1/asks/:id로 와서 사용자 메시지로 이어진다.
      moreKits: ({ botId, readOnly }) => [
        askToolKit({
          store: asks,
          botId,
          notify: (ask) => {
            publishAsk(ask);
            const name = bots.get(ask.botId)?.name ?? ask.botId;
            // 푸시에는 질문 원문(일정·개인 내용)을 싣지 않는다. 앱이 카드 목록 API에서 읽는다.
            void push.notify(user.id, {
              title: `${name}의 질문`,
              body: '답을 골라 주세요',
              data: { type: 'ask', askId: ask.id, botId: ask.botId },
            });
          },
        }),
        skillToolKit({ store: skills, botId, readOnly }),
        jobToolKit({ jobs, userId: user.id, botId, readOnly }),
        githubToolKit({ projects: () => projects.list(), token: githubToken, fetch: opts.githubFetch }),
      ],
      botBlock: (botId) => skillBlock(skills.forBot(botId)),
      // 봇이 고른 켜진 바깥 연결(MCP·Google). MCP 토큰은 실행 직전에 풀어 헤더로만, Google은 도구 호출마다 받는다.
      // 봇 브라우저 도구도 여기서 준다(모든 봇이 기본으로 쓰고, 봇 설정에서 끌 수 있다).
      connectionKits: async (botIds, botId, runId) => [
        ...(browser
          ? [browserToolKit({ manager: browser, userId: user.id, botId, logins, handoffs, runId })]
          : []),
        ...(await connections.forRun(botIds)).map((c) => connectionKit(c, botId, config.timezone)),
      ],
      lightModel: config.lightModel,
      maxConcurrentRuns: config.maxConcurrentRuns,
      // 하루 한도를 다 썼으면 대화·루틴·방 모두 새 실행을 시작하지 않는다(429 daily_limit). 방은 메시지를 남기기 전에 거절한다.
      admit: () => limits.check(user.id),
      onEvent: (botId, runId, e, roomId) => {
        const { name, data } = toSse(e, roomId === undefined ? { botId, runId } : { botId, runId, roomId });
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
    const rooms = new RoomStore(db, user.id, (id) => bots.get(id) !== undefined);
    const roomChat = new RoomService(rooms, {
      chat,
      bots,
      // 멘션도 답장 대상도 없으면 가벼운 모델이 답할 봇을 고른다.
      pick: (members, recent) =>
        pickByJudge(
          {
            runner,
            model: config.lightModel,
            cwd,
            recordUsage: (model, usage, cost) => store.recordUsage('room_pick', model, usage, cost),
          },
          members,
          recent,
        ),
      publish: ({ type, ...data }) => {
        if (data.message.role === 'bot' && data.message.botId !== 'assistant') wake();
        events.publish(type, data);
      },
    });
    const s = {
      cwd,
      store,
      memory,
      bots,
      tasks,
      runs,
      approvals,
      events,
      chat,
      routines,
      connections,
      logins,
      handoffs,
      rooms,
      roomChat,
      skills,
      projects,
      asks,
    };
    scopes.set(user.id, s);
    return s;
  }

  const scheduler = new RoutineScheduler(db, {
    timeZone: config.timezone,
    now,
    dailyRunLimit: config.routineDailyRunLimit,
    blocked: (userId) => limits.blocked(userId),
    // 한도 때문에 건너뛴 예약 실행은 하루 한 번만 알린다(같은 알림을 되풀이하지 않는다).
    onBlocked: (userId, reason) => {
      if (!limits.firstNoticeToday(userId)) return;
      const body = `${reason} 그때까지 예약 실행은 쉬어요.`;
      void push.notify(userId, { title: '오늘 한도를 다 썼어요', body, data: { type: 'daily_limit' } });
    },
    chat: (userId) => {
      const u = accounts.user(userId);
      return u && scope(u).chat;
    },
    newsAccess: (userId, botId) => {
      const u = accounts.user(userId);
      if (!u) return '';
      const { connections, bots } = scope(u);
      const grants = bots.get(botId)?.tools ?? [];
      return JSON.stringify(
        connections.botConnectionIds(botId).flatMap((id) => {
          const c = connections.get(id);
          if (c?.kind !== 'google' || !c.enabled || c.oauth?.status !== 'connected') return [];
          const scopes = c.oauth.scopes && [...new Set(c.oauth.scopes)].sort();
          return [[id, connections.newsSince(id), autoRead(grants, id), scopes]];
        }),
      );
    },
    // check 루틴의 바깥 새 소식: 그 봇에 연결된 켜진 Google 계정의 새 메일과 새로 생기거나 바뀐 일정.
    outsideNews: async (userId, routine, sinceFor, until) => {
      const u = accounts.user(userId);
      if (!u) return [];
      const s = scope(u);
      // 봇 설정에서 그 읽기 도구를 매번 승인(ask)이나 막기(block)로 둔 서비스는 자동으로 읽지 않는다.
      // 사용자 결정(2026-12-11): 기본(review)인 봇은 자동으로 읽는다. 읽은 내용은 판단 모델과, 알리기로 하면 그 예약의
      // 봇(사용자에게 말을 거는 같은 봇)의 지시에 바깥 글로 들어간다. 다른 봇이나 바깥으로는 보내지 않는다.
      const grants = s.bots.get(routine.botId)?.tools ?? [];
      const ready = await s.connections.forRun([routine.botId]);
      const all = await Promise.all(
        s.connections.botConnectionIds(routine.botId).map((id) => {
          const google = ready.find((c) => c.id === id)?.google;
          if (!google) {
            // forRun은 토큰 갱신이 잠시 실패해도 연결을 뺀다. 여전히 로그인된 계정이면 읽기 실패로 남긴다.
            const c = s.connections.get(id);
            if (c?.kind !== 'google' || !c.enabled || c.oauth?.status !== 'connected') return [];
          }
          const allow = autoRead(grants, id);
          const newsSince = s.connections.newsSince(id);
          return googleNews(google, sinceFor, until, config.timezone, allow, id, newsSince);
        }),
      );
      return all.flat();
    },
    // check 루틴이 앞일을 내다볼 때 보는 다가오는 일정: 그 봇에 연결된 켜진 Google 계정의 캘린더.
    // 새 소식과 같은 규칙으로, 봇 설정에서 캘린더 읽기를 승인(ask)이나 막기(block)로 둔 계정은 읽지 않는다.
    upcoming: async (userId, routine, from, to) => {
      const u = accounts.user(userId);
      if (!u) return [];
      const s = scope(u);
      const grants = s.bots.get(routine.botId)?.tools ?? [];
      const ready = await s.connections.forRun([routine.botId]);
      const all = await Promise.allSettled(
        s.connections.botConnectionIds(routine.botId).map(async (id) => {
          const c = s.connections.get(id);
          if (
            c?.kind !== 'google' ||
            !c.enabled ||
            c.oauth?.status !== 'connected' ||
            !autoRead(grants, id).calendar
          )
            return [];
          const google = ready.find((entry) => entry.id === id)?.google;
          if (!google) throw new Error('Google 토큰 갱신을 기다리고 있어요.');
          const source = `${id}:${s.connections.newsSince(id)}`;
          const events = await upcomingEvents(google, from, to, config.timezone);
          return events.map((event) =>
            event.timedId ? { ...event, timedId: `${source}:${event.timedId}` } : event,
          );
        }),
      );
      // 한 계정이 일시적으로 끊겨도 다른 계정의 일정은 보여 준다. 실패한 계정은 다음에 다시 본다.
      const items = all.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).sort((a, b) => a.at - b.at);
      return { items, partial: all.some((r) => r.status === 'rejected') };
    },
    // check 루틴: 가벼운 모델이 새 소식과 기억·할 일·최근 대화를 보고 지금 먼저 말할지 정한다.
    judge: async (userId, routine, news, ahead) => {
      const u = accounts.user(userId);
      if (!u) return { speak: false };
      const s = scope(u);
      return judgeCheck(
        {
          runner,
          model: config.lightModel,
          cwd: s.cwd,
          timeZone: config.timezone,
          store: s.store,
          memory: () => s.memory.promptBlock(),
          openTasks: () => s.tasks.list({ status: 'running' }),
          mayRevisit: () =>
            routine.botId === 'assistant' &&
            withRoutineGrants(s.bots.get(routine.botId)?.tools ?? []).some(
              (g) => g.name === ROUTINE_TOOLS.create && g.level === 'review',
            ),
          now,
        },
        routine,
        news,
        ahead,
      );
    },
  });
  scheduler.failStale();
  // 비서가 먼저 살피기는 기본 동작이라 회원마다 켜 둔다(없으면 만들고 꺼져 있으면 다시 켠다).
  ensureAssistantChecks(db, now(), config.timezone);

  // 작업자 켜짐·꺼짐이 바뀌면 그 회원의 이벤트 채널로 알린다.
  const workers = new Workers(db, {
    now,
    publish: (userId, type, data) => {
      const u = accounts.user(userId);
      if (u) scope(u).events.publish(type, data);
    },
  });

  // 개발 작업. 끝나면(done·failed) 맡긴 봇의 대화에 결과를 남기고, 앱이 이벤트 채널을 듣고 있지 않으면 푸시로 알린다.
  const jobs = new Jobs(db, {
    now,
    workers,
    publish: (userId, type, data) => {
      const u = accounts.user(userId);
      if (u) scope(u).events.publish(type, data);
    },
    report: (userId, job, text) => {
      const u = accounts.user(userId);
      if (!u) return undefined;
      const s = scope(u);
      return s.chat.afterRuns(job.botId, () => {
        const message = s.store.addMessage('assistant', text, job.botId, now(), 'job');
        if (s.events.listenerCount === 0)
          void push.notify(userId, {
            title: s.bots.get(job.botId)?.name ?? job.botId,
            // 결과 내용은 싣지 않는다(답 알림과 같은 까닭).
            body: job.status === 'done' ? '맡긴 작업이 끝났어요.' : '맡긴 작업이 실패했어요.',
            data: { type: 'job', jobId: job.id, botId: job.botId },
          });
        return message;
      });
    },
  });

  registerStatusRoutes(router, { db, startedAt });
  registerAccountRoutes(router, { accounts, db, config, now, closeSession: (a) => channels.closeSession(a) });
  registerPushRoutes(router, { pushTokens });
  registerSettingsRoutes(router, { db });
  registerChatRoutes(router, { scope });
  registerEventRoutes(router, { scope, channels, pingMs });
  registerRunRoutes(router, { scope });
  registerBotRoutes(router, { scope, now });
  registerTaskRoutes(router, { scope });
  registerApprovalRoutes(router, { scope });
  registerAskRoutes(router, {
    scope: (user) => {
      const s = scope(user);
      return {
        asks: s.asks,
        chat: s.chat,
        // 고른 버튼의 remember 문장은 사용자의 선호로 기억한다(다음 판단에 쓰여 다시 묻지 않게).
        remember: (content) => {
          const id = s.memory.add(content, 'preference');
          return id === null ? null : () => void s.memory.remove(id);
        },
        publish: (ask) => s.events.publish('ask', { botId: ask.botId, ask }),
      };
    },
  });
  registerRoutineRoutes(router, {
    scope,
    scheduler,
    now,
    // PUBLIC_URL이 없으면 경로만 준다(앱이 서버 주소를 붙인다).
    hookUrl: (hookId) => `${config.publicUrl ?? ''}/v1/hooks/${hookId}`,
    receive: (hookId, headers, body) => {
      // 보관함 키가 없으면 어떤 id든 같은 503이다(루틴이 있는지 드러나지 않게 먼저 본다).
      vault.assertReady();
      return receiveHook(
        {
          db,
          now,
          find: (id) => routineByHook(db, id),
          secret: (userId, routineId) => vault.reveal(userId, hookSecretName(routineId)),
          run: (r, event, at) => scheduler.runHook(r, event, at),
        },
        hookId,
        headers,
        body,
      );
    },
  });
  registerUsageRoutes(router, { scope, config, limits, members: accounts });
  registerMemoryRoutes(router, { scope });
  registerConnectionRoutes(router, {
    scope,
    logins: new PendingLogins(config.publicUrl),
    now,
  });
  registerLoginRoutes(router, {
    scope,
    clearCookies: async (userId, botId, origin) => {
      if (browser) await (await browser.session(userId, botId)).clearCookies(origin);
    },
  });
  registerBrowserRoutes(router, { scope, channels, pingMs });
  registerRoomRoutes(router, { scope });
  registerSkillRoutes(router, { scope });
  registerWorkerRoutes(router, { workers, pingMs, onReady: (auth) => jobs.ready(auth) });
  registerJobRoutes(router, { jobs, workers });
  registerProjectRoutes(router, { scope });
  registerGithubRoutes(router, { scope, vault, now });

  const server = createServer(router.handle);
  const closeEvents = () => {
    channels.closeAll();
    workers.closeAll();
  };
  const closeBrowsers = async () => browser?.closeAll();
  return {
    server,
    router,
    db,
    accounts,
    push,
    scope,
    routines: scheduler,
    workers,
    jobs,
    closeEvents,
    closeBrowsers,
    limits,
  };
}
