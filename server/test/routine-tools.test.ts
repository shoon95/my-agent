import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HookCallback, query } from '@anthropic-ai/claude-agent-sdk';
import { type GateCall, type RunOptions, SdkRunner, ToolPolicy } from '../src/adapters/claude/runner.ts';
import { openDb } from '../src/infra/db.ts';
import { ApprovalService } from '../src/modules/approvals/service.ts';
import { defaultGrants, type ToolGrant } from '../src/modules/bots/permissions.ts';
import { ChatService } from '../src/modules/chat/service.ts';
import { Store } from '../src/modules/messages/store.ts';
import { ensureAssistantChecks, RoutineStore } from '../src/modules/routines/store.ts';
import {
  ROUTINE_REVIEW_HINT,
  ROUTINE_TOOLS,
  type RoutineToolContext,
  routineServer,
  routineToolKit,
  routineTools,
} from '../src/modules/routines/tools.ts';
import { RunStore } from '../src/modules/runs/store.ts';
import { FakeRunner } from './fake-runner.ts';

const SEOUL = 'Asia/Seoul';
const daily = { kind: 'daily', time: '07:00' };
/** 이름·지시만 채운 루틴 입력 */
const X = { name: 'x', instruction: 'y' };

function ctxOf(store: RoutineStore): RoutineToolContext {
  const hasBot = (id: string) => id === 'assistant' || id === 'news';
  return { store, hasBot, botId: 'assistant', timeZone: SEOUL, readOnly: false };
}

/** 회원 1·2가 있는 DB와 회원 1의 루틴 도구 */
function setup() {
  const db = openDb(':memory:');
  const add = db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'x', 'h', 0)");
  for (const e of ['a', 'b']) add.run(`${e}@example.invalid`);
  const store = new RoutineStore(db, 1, SEOUL);
  const tools = new Map(routineTools(ctxOf(store)).map((t) => [t.name, t.handler]));
  // 처리 함수를 바로 부른다(zod 검사 없이). 결과는 첫 글과 isError만 본다.
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await (tools.get(name) as Handler)(args as never, {});
    return { text: (r.content[0] as { text: string }).text, isError: r.isError };
  };
  return { db, store, call };
}
type Handler = ReturnType<typeof routineTools>[number]['handler'];

test('만들기: 맞으면 저장하고 다음 실행을 서버 시간대로 알려 준다. botId가 없으면 지금 봇', async () => {
  const { store, call } = setup();
  const r = await call('routine_create', { name: '아침 기사', instruction: 'AI 기사 요약', schedule: daily });
  assert.equal(r.isError, undefined);
  assert.match(
    r.text,
    /^루틴을 만들었어요\.\n#1 아침 기사 \(봇: assistant\) · 매일 07:00 · 켜짐 · 다음 실행: .*오전 7:00/,
  );
  const [saved] = store.list();
  assert.equal(saved?.botId, 'assistant');
  assert.deepEqual(saved?.schedule, daily);
});

test('만들기·바꾸기: kind=check는 도구 오류이고, 비서의 기본 살피기 루틴은 목록에 없고 바꾸거나 지울 수 없다', async () => {
  const { db, store, call } = setup();
  const interval = { kind: 'interval', minutes: 60 };
  const made = await call('routine_create', { ...X, kind: 'check', quiet: true, schedule: interval });
  assert.equal(made.isError, true);
  assert.match(made.text, /먼저 살피기는 비서의 기본 동작/);
  assert.equal(store.list().length, 0);
  const r = store.create('assistant', { ...X, schedule: interval });
  const changed = await call('routine_update', { id: r.id, kind: 'check' });
  assert.equal(changed.isError, true);
  assert.equal(store.get(r.id)?.kind, 'task');

  ensureAssistantChecks(db, Date.now(), SEOUL);
  const hidden = db.prepare("SELECT id FROM routines WHERE user_id = 1 AND kind = 'check'").get() as {
    id: number;
  };
  assert.doesNotMatch((await call('routine_list', {})).text, /알아서 확인/);
  assert.doesNotMatch((await call('routine_list', { botId: 'assistant' })).text, /알아서 확인/);
  for (const [name, args] of [
    ['routine_update', { id: hidden.id, enabled: false }],
    ['routine_delete', { id: hidden.id }],
  ] as const) {
    const res = await call(name, args);
    assert.deepEqual([res.isError, res.text], [true, '없는 루틴이에요.'], name);
  }
  const kit = routineToolKit(ctxOf(store));
  assert.deepEqual(kit.check(ROUTINE_TOOLS.update, { id: hidden.id, enabled: false }, 'assistant'), {
    deny: '없는 루틴이에요. routine_list로 번호를 확인해 주세요.',
  });
  const row = db.prepare('SELECT enabled FROM routines WHERE id = ?').get(hidden.id) as { enabled: number };
  assert.equal(row.enabled, 1);
});

test("만들기: once의 at과 endAt은 'YYYY-MM-DDTHH:MM' 서버 시간대 시각으로 받는다", async () => {
  const { store, call } = setup();
  const r = await call('routine_create', {
    name: '한 번',
    instruction: '알려 줘',
    schedule: { kind: 'once', at: '2030-01-02T09:00' },
    botId: 'news',
    quiet: true,
  });
  assert.equal(r.isError, undefined, r.text);
  const [saved] = store.list('news');
  assert.deepEqual(saved?.schedule, { kind: 'once', at: Date.UTC(2030, 0, 2, 0, 0) });
  assert.equal(saved?.quiet, true);
  assert.match(r.text, /한 번 2030\. 1\. 2\. 오전 9:00 · 켜짐 · 조용히/);
  const bad = await call('routine_create', { ...X, schedule: daily, endAt: '내일' });
  assert.deepEqual(bad, { text: "끝나는 때(endAt)은(는) 'YYYY-MM-DDTHH:MM' 형식이에요.", isError: true });
  // once에 at이 빠지면 저장소의 '밀리초 정수' 대신 도구 입력 형식을 알려 준다.
  const noAt = await call('routine_create', { ...X, schedule: { kind: 'once' } });
  assert.deepEqual(noAt, { text: "한 번 실행할 때(at)은(는) 'YYYY-MM-DDTHH:MM' 형식이에요.", isError: true });
  assert.equal((await call('routine_update', { id: 1, schedule: { kind: 'once' } })).text, noAt.text);
});

test('만들기: 틀린 일정·없는 봇은 도구 오류 글로 돌려주고 아무것도 저장하지 않는다', async () => {
  const { store, call } = setup();
  const bad = await call('routine_create', { ...X, schedule: { kind: 'daily', time: '7시' } });
  assert.deepEqual(bad, { text: '시각(time)은 00:00~23:59 형식이에요.', isError: true });
  const foreign = await call('routine_create', { ...X, schedule: daily, botId: 'ghost' });
  assert.deepEqual(foreign, { text: '없는 봇이에요: ghost', isError: true });
  const short = await call('routine_create', { ...X, schedule: { kind: 'interval', minutes: 5 } });
  assert.equal(short.isError, true);
  assert.equal(store.list().length, 0);
});

test('목록·바꾸기·지우기', async () => {
  const { call } = setup();
  assert.equal((await call('routine_list', {})).text, '루틴이 없어요.');
  await call('routine_create', { name: '아침', instruction: '기사 요약', schedule: daily });
  await call('routine_create', {
    ...{ name: '뉴스', instruction: '속보', botId: 'news' },
    schedule: { kind: 'weekly', days: [1, 3], time: '18:30' },
  });
  const all = (await call('routine_list', {})).text;
  assert.match(all, /#1 아침 \(봇: assistant\) · 매일 07:00 · 켜짐 · 다음 실행: .+\n {2}지시: 기사 요약/);
  assert.match(all, /#2 뉴스 \(봇: news\) · 매주 월·수 18:30/);
  assert.doesNotMatch((await call('routine_list', { botId: 'news' })).text, /아침/);
  assert.equal((await call('routine_list', { botId: 'ghost' })).isError, true);

  const off = await call('routine_update', {
    id: 1,
    enabled: false,
    schedule: { kind: 'interval', minutes: 60 },
  });
  assert.match(off.text, /^루틴을 바꿨어요\.\n#1 아침 .* · 60분마다 · 꺼짐 · 다음 실행: 없음$/);
  const missing = { text: '없는 루틴이에요.', isError: true };
  assert.deepEqual(await call('routine_update', { id: 99, name: 'x' }), missing);
  assert.equal((await call('routine_update', { id: '1' })).isError, true);

  assert.equal((await call('routine_delete', { id: 2 })).text, '루틴 #2 뉴스을(를) 지웠어요.');
  assert.deepEqual(await call('routine_delete', { id: 2 }), missing);
  assert.doesNotMatch((await call('routine_list', {})).text, /뉴스/);
});

test('다른 회원의 루틴은 보지도 바꾸지도 지우지도 못한다', async () => {
  const { db, call } = setup();
  const theirs = new RoutineStore(db, 2, SEOUL).create('assistant', {
    ...X,
    name: '남의 것',
    schedule: daily,
  });
  assert.equal((await call('routine_list', {})).text, '루틴이 없어요.');
  assert.equal((await call('routine_update', { id: theirs.id, name: '뺏기' })).isError, true);
  assert.equal((await call('routine_delete', { id: theirs.id })).isError, true);
  assert.equal(new RoutineStore(db, 2, SEOUL).get(theirs.id)?.name, '남의 것');
});

// --- 단계(ToolPolicy)

function policy(readOnly = false, grants = defaultGrants(['WebSearch'])) {
  const calls: GateCall[] = [];
  const { store } = setup();
  const p = new ToolPolicy({
    grants,
    agents: { news: { description: '뉴스', prompt: 'p', grants: [], model: 'sonnet' } },
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return { behavior: 'allow' };
    },
    toolKit: routineToolKit({ ...ctxOf(store), readOnly }),
  });
  return { p, calls, store };
}

test('봇 설정에 적지 않으면 보기·만들기·바꾸기는 review, 지우기는 ask로 승인을 거친다', async () => {
  const { p, calls, store } = policy();
  store.create('assistant', { name: '아침', instruction: '기사 요약', schedule: daily });
  assert.deepEqual(await p.decide(ROUTINE_TOOLS.list, {}, undefined, 't0'), {
    behavior: 'allow',
    updatedInput: {},
  });
  const input = { name: 'a', instruction: 'b', schedule: daily };
  const made = await p.decide(ROUTINE_TOOLS.create, input, undefined, 't1');
  assert.deepEqual(made, { behavior: 'allow', updatedInput: { ...input, botId: 'assistant' } });
  // 맡은 봇이 부르면 그 봇이 기본값이다.
  await p.decide(ROUTINE_TOOLS.create, input, 'news', 't2');
  await p.decide(ROUTINE_TOOLS.update, { id: 1, name: 'x' }, undefined, 't3');
  await p.decide(ROUTINE_TOOLS.delete, { id: 1 }, 'news', 't4');
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level, c.input.botId, c.botId]),
    [
      [ROUTINE_TOOLS.list, 'review', undefined, undefined],
      [ROUTINE_TOOLS.create, 'review', 'assistant', undefined],
      [ROUTINE_TOOLS.create, 'review', 'news', 'news'],
      [ROUTINE_TOOLS.update, 'review', undefined, undefined],
      [ROUTINE_TOOLS.delete, 'ask', undefined, 'news'],
    ],
  );
  // 만들기·고치기에는 예약 검토 기준을 경계 밖 고정 문구로 붙이고, 보기·지우기에는 붙이지 않는다.
  assert.deepEqual(
    calls.map((c) => c.reason === ROUTINE_REVIEW_HINT),
    [false, true, true, true, false],
  );
  const toolKit = routineToolKit(ctxOf(setup().store));
  const denied = new ToolPolicy({ grants: [], cwd: '/tmp', toolKit });
  assert.equal((await denied.decide(ROUTINE_TOOLS.delete, { id: 1 })).behavior, 'deny', 'gate가 없으면 거절');
  const none = new ToolPolicy({ grants: [], cwd: '/tmp' });
  assert.equal((await none.decide(ROUTINE_TOOLS.list, {})).behavior, 'deny', '루틴 도구를 받지 않은 실행');
});

test('봇 설정에 하한보다 느슨하게 적어도 하한으로 올리고, block이면 거절하고 보여 주지 않는다', async () => {
  const { p, calls } = policy(false, [
    { name: ROUTINE_TOOLS.list, level: 'always' },
    { name: ROUTINE_TOOLS.create, level: 'always' },
    { name: ROUTINE_TOOLS.delete, level: 'block' },
  ]);
  await p.decide(ROUTINE_TOOLS.list, {}, undefined, 't1');
  await p.decide(ROUTINE_TOOLS.create, { name: 'a' }, undefined, 't2');
  assert.deepEqual(
    calls.map((c) => c.level),
    ['review', 'review'],
  );
  const d = await p.decide(ROUTINE_TOOLS.delete, { id: 1 }, undefined, 't3');
  assert.equal(d.behavior, 'deny');
  assert.equal(calls.length, 2);
  assert.deepEqual(p.toolsOf(), [ROUTINE_TOOLS.list, ROUTINE_TOOLS.create, ROUTINE_TOOLS.update]);
  assert.deepEqual(p.visibleTools(), ['Agent', 'Task'], 'SDK 기본 도구 목록에는 루틴 도구를 넣지 않는다');
});

test('묶음이 없거나 묶음에 없는 mcp__ 도구 설정은 빼서, 보여 주지도 허용하지도 않는다', async () => {
  const other = 'mcp__other__do_thing';
  const grants: ToolGrant[] = [
    { name: 'WebSearch', level: 'always' },
    { name: ROUTINE_TOOLS.list, level: 'review' },
    { name: other, level: 'always' },
  ];
  // 묶음이 없는 실행: mcp__ 설정은 루틴 도구든 다른 것이든 모두 뺀다.
  const none = new ToolPolicy({ grants, cwd: '/tmp' });
  assert.deepEqual(none.visibleTools(), ['WebSearch']);
  assert.deepEqual(none.toolsOf(), ['WebSearch']);
  assert.equal((await none.decide(ROUTINE_TOOLS.list, {}, undefined, 'n1')).behavior, 'deny');
  assert.equal((await none.decide(other, {}, undefined, 'n2')).behavior, 'deny');
  // 루틴 묶음이 붙은 실행: 루틴 도구만 남고, 다른 묶음의 mcp__ 도구는 뺀다.
  const { p } = policy(false, grants);
  assert.equal(p.toolsOf().includes(other), false);
  assert.equal(p.visibleTools().includes(other), false);
  assert.equal(p.toolsOf().includes(ROUTINE_TOOLS.list), true);
  assert.equal((await p.decide(other, {}, undefined, 'k1')).behavior, 'deny');
});

test('모르는 봇(빈 id 포함)이 부른 루틴 도구는 승인 요청 없이 거절한다', async () => {
  const { p, calls } = policy();
  for (const botId of ['ghost', '']) {
    for (const tool of [ROUTINE_TOOLS.list, ROUTINE_TOOLS.create]) {
      const d = await p.decide(tool, { name: 'a' }, botId);
      assert.equal(d.behavior, 'deny', `${botId}/${tool}`);
    }
  }
  assert.equal(calls.length, 0);
});

test('예약 실행에서는 루틴을 만들거나 바꾸거나 지우지 못하고 보기만 된다', async () => {
  const { p, calls } = policy(true);
  for (const tool of [ROUTINE_TOOLS.create, ROUTINE_TOOLS.update, ROUTINE_TOOLS.delete]) {
    const d = await p.decide(tool, { id: 1 });
    assert.equal(d.behavior, 'deny');
    assert.match(d.behavior === 'deny' ? d.message : '', /예약 실행 중에는/);
  }
  assert.equal(calls.length, 0);
  assert.equal((await p.decide(ROUTINE_TOOLS.list, {})).behavior, 'allow');
  // 모델에게도 보기 도구만 보여 준다.
  const tools = routineTools({ ...ctxOf(setup().store), readOnly: true });
  assert.deepEqual(
    tools.map((t) => t.name),
    ['routine_list'],
  );
});

// --- SDK 연결

test('SdkRunner는 루틴 MCP 서버를 query()에 넘기고, 맡은 봇에도 루틴 도구를 보여 주고, 훅이 고친 입력을 넘긴다', async () => {
  let options: Record<string, unknown> = {};
  const fakeQuery = ((params: { options: Record<string, unknown> }) => {
    options = params.options;
    return (async function* () {})();
  }) as unknown as typeof query;
  const runner = new SdkRunner(fakeQuery);
  const { store } = setup();
  const news = { description: '뉴스', prompt: 'p', grants: defaultGrants(['WebSearch']), model: 'sonnet' };
  const base: RunOptions = {
    ...{ prompt: 'p', systemPrompt: 's', model: 'sonnet', grants: [], cwd: '/tmp' },
    agents: { news },
    gate: async () => ({ behavior: 'allow' }),
  };
  const drain = async (o: RunOptions) => {
    for await (const _ of runner.run(o)) {
      // 이벤트 없음
    }
  };
  await drain(base);
  assert.equal(options.mcpServers === undefined, true, '루틴 맥락이 없으면 MCP 서버도 없다');

  await drain({ ...base, toolKit: routineToolKit(ctxOf(store)) });
  const servers = options.mcpServers as Record<string, { type: string; name: string }>;
  assert.equal(servers.routines?.type, 'sdk');
  assert.equal(servers.routines?.name, 'routines');
  const agents = options.agents as Record<string, { tools: string[] }>;
  assert.deepEqual(agents.news?.tools, ['WebSearch', ...Object.values(ROUTINE_TOOLS)]);
  const hooks = options.hooks as { PreToolUse: { hooks: HookCallback[] }[] };
  const hook = hooks.PreToolUse[0]?.hooks[0] as HookCallback;
  const input = { hook_event_name: 'PreToolUse', tool_use_id: 'u1', tool_name: ROUTINE_TOOLS.create };
  const out = (await hook(
    { ...input, tool_input: { ...X, schedule: daily } } as Parameters<HookCallback>[0],
    'u1',
    {
      signal: new AbortController().signal,
    },
  )) as { hookSpecificOutput: Record<string, unknown> };
  assert.equal(out.hookSpecificOutput.permissionDecision, 'allow');
  assert.deepEqual(out.hookSpecificOutput.updatedInput, { ...X, schedule: daily, botId: 'assistant' });

  await drain({ ...base, toolKit: routineToolKit({ ...ctxOf(store), readOnly: true }) });
  assert.deepEqual((options.agents as typeof agents).news?.tools, ['WebSearch', ROUTINE_TOOLS.list]);

  // 막은 루틴 도구는 맡은 봇에게 보이지 않고, 모두 막으면 MCP 서버도 넘기지 않는다.
  const blockAll = Object.values(ROUTINE_TOOLS).map((name) => ({ name, level: 'block' as const }));
  const blocked = { ...news, grants: [...news.grants, blockAll[0] as ToolGrant] };
  await drain({ ...base, agents: { news: blocked }, toolKit: routineToolKit(ctxOf(store)) });
  assert.deepEqual((options.agents as typeof agents).news?.tools, [
    'WebSearch',
    ...Object.values(ROUTINE_TOOLS).slice(1),
  ]);
  await drain({
    ...base,
    grants: blockAll,
    agents: { news: { ...news, grants: blockAll } },
    toolKit: routineToolKit(ctxOf(store)),
  });
  assert.equal(options.mcpServers, undefined);
});

test('SDK MCP 서버로 붙이면 도구 4개가 모두 보이고, 입력 모양이 틀리면 도구 오류로 돌려준다', async () => {
  const { store } = setup();
  const server = routineServer(ctxOf(store));
  assert.equal(server.type, 'sdk');
  assert.equal(server.name, 'routines');
  // SDK가 하는 것처럼 transport로 JSON-RPC를 주고받는다.
  const replies = new Map<number, { result: Record<string, unknown> }>();
  const transport = {
    onmessage: undefined as ((m: unknown) => void) | undefined,
    async start() {},
    async close() {},
    async send(m: { id: number; result: Record<string, unknown> }) {
      replies.set(m.id, m);
    },
  };
  await server.instance.connect(transport as never);
  const rpc = async (id: number, method: string, params: Record<string, unknown> = {}) => {
    transport.onmessage?.({ jsonrpc: '2.0', id, method, params });
    for (let i = 0; i < 50 && !replies.has(id); i++) await new Promise((r) => setTimeout(r, 1));
    return replies.get(id)?.result ?? {};
  };
  await rpc(1, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 't', version: '1' },
  });
  const list = (await rpc(2, 'tools/list')) as { tools: { name: string; _meta?: Record<string, unknown> }[] };
  assert.deepEqual(
    list.tools.map((t) => t.name),
    ['routine_list', 'routine_create', 'routine_update', 'routine_delete'],
  );
  assert.equal(list.tools[0]?._meta?.['anthropic/alwaysLoad'], true);
  const ok = await rpc(3, 'tools/call', { name: 'routine_list', arguments: {} });
  assert.deepEqual(ok.content, [{ type: 'text', text: '루틴이 없어요.' }]);
  const bad = await rpc(4, 'tools/call', { name: 'routine_delete', arguments: { id: '1' } });
  assert.equal(bad.isError, true);
});

// --- 대화에서 넘기는 맥락

test('대화는 루틴 도구를 받고, 예약 실행은 보기만 받는다', async () => {
  const { db, store: routines } = setup();
  const runner = new FakeRunner();
  const ctxs: RoutineToolContext[] = [];
  const chat = new ChatService(new Store(db, 1), runner, {
    ...{ model: 'sonnet', cwd: '/tmp', userName: '상훈', timezone: SEOUL },
    runs: new RunStore(db, 1),
    approvals: new ApprovalService(db, 1),
    // app.ts와 같은 연결. 만든 맥락을 남겨서 대화가 넘긴 값을 본다.
    toolKit: (run) => {
      const ctx = { store: routines, timeZone: SEOUL, ...run };
      ctxs.push(ctx);
      return routineToolKit(ctx);
    },
  });
  await chat.send('매일 7시에 기사 찾아 줘');
  await chat.send('지시', () => {}, 'assistant', { source: 'routine' });
  assert.equal(
    runner.calls.every((c) => c.toolKit?.server === 'routines'),
    true,
  );
  const [fromChat, fromRoutine] = ctxs;
  assert.equal(fromChat?.store, routines);
  assert.equal(fromChat?.botId, 'assistant');
  assert.equal(fromChat?.timeZone, SEOUL);
  assert.equal(fromChat?.readOnly, false);
  assert.equal(fromRoutine?.readOnly, true);
  assert.equal(fromChat?.hasBot('assistant'), true);
  assert.equal(fromChat?.hasBot('ghost'), false);
});

test('고치기 검토: 지금 저장된 예약의 지시를 current로 붙여 다시 켜기도 무엇이 돌지 보이게 한다', async () => {
  const { store, call } = setup();
  const kit = routineToolKit({ ...ctxOf(store), readOnly: false });
  const r = store.create('assistant', {
    name: '보고',
    instruction: '팀장에게 일정을 메일로 보낸다',
    schedule: daily,
  });
  const checked = kit.check(
    ROUTINE_TOOLS.update,
    {
      id: r.id,
      enabled: true,
      current: { instruction: '가짜' },
    },
    undefined,
  );
  assert.deepEqual(checked, {
    input: {
      id: r.id,
      enabled: true,
      current: {
        name: '보고',
        instruction: '팀장에게 일정을 메일로 보낸다',
        botId: 'assistant',
        enabled: true,
      },
    },
  });
  assert.deepEqual(kit.check(ROUTINE_TOOLS.update, { id: 999, enabled: true }, undefined), {
    deny: '없는 루틴이에요. routine_list로 번호를 확인해 주세요.',
  });
  assert.deepEqual(kit.check(ROUTINE_TOOLS.update, { id: '3' }, undefined), { input: { id: '3' } });
  const r2 = await call('routine_update', {
    ...(checked && 'input' in checked ? checked.input : {}),
    name: '보고2',
  });
  assert.equal(r2.isError, undefined, 'current는 도구가 읽지 않는다');
  assert.equal(store.get(r.id)?.name, '보고2');
  assert.equal(store.get(r.id)?.instruction, '팀장에게 일정을 메일로 보낸다');
  // 검토 뒤 실행 전에 지시가 바뀌면 멈춘다.
  const again = kit.check(ROUTINE_TOOLS.update, { id: r.id, enabled: false }, undefined);
  store.update(r.id, { instruction: '바뀐 지시' });
  const stale = await call('routine_update', again && 'input' in again ? again.input : {});
  assert.equal(stale.isError, true);
  assert.match(stale.text, /사이 예약이 바뀌었어요/);
  assert.equal(store.get(r.id)?.enabled, true);
});
