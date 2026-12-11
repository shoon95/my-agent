import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { HookCallback, Options, query } from '@anthropic-ai/claude-agent-sdk';
import {
  type GateCall,
  PRIVATE_READ_NOTE,
  SdkRunner,
  type ToolKit,
  ToolPolicy,
} from '../src/adapters/claude/runner.ts';
import { listTools, MAX_TOOLS } from '../src/adapters/mcp/client.ts';
import { createApp } from '../src/compose.ts';
import type { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { connectionKit, headerValue } from '../src/modules/connections/kit.ts';
import { ConnectionStore } from '../src/modules/connections/store.ts';
import { Vault } from '../src/modules/vault/service.ts';

/** 테스트마다 새로 만드는 가짜 토큰. 프롬프트·이벤트·기록·로그·응답에 나오면 안 된다. */
const TOKEN = `tok_${randomBytes(18).toString('hex')}`;
const READ = { name: 'read_wiki', description: '위키를 읽는다', annotations: { readOnlyHint: true } };
const WRITE = { name: 'write.page', description: 'x'.repeat(900), annotations: { destructiveHint: true } };
const SAFE = { name: 'touch', annotations: { destructiveHint: false } };

// --- 흉내 MCP 서버: initialize → initialized → tools/list. 모드에 따라 JSON·SSE로 답하거나 일부러 틀리게 답한다.
type Mode = 'json' | 'sse' | 'hang' | 'text' | 'redirect' | 'unauthorized' | 'jsonrpc_error';
const mock = {
  mode: 'json' as Mode,
  tools: [READ, WRITE, SAFE] as unknown[],
  seen: [] as Record<string, unknown>[],
};
const server = createServer(async (req, res) => {
  if (req.method === 'DELETE') return void res.writeHead(200).end();
  const msg = JSON.parse(await body(req)) as { id?: number; method: string };
  mock.seen.push({ method: msg.method, ...req.headers });
  const { mode } = mock;
  if (mode === 'hang') return;
  if (mode === 'redirect') return void res.writeHead(302, { location: 'https://example.com/' }).end();
  if (mode === 'unauthorized') return void res.writeHead(401).end();
  if (msg.id === undefined) return void res.writeHead(202).end();
  const result =
    msg.method === 'initialize'
      ? {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake', version: '1' },
        }
      : { tools: mock.tools };
  const reply = mode === 'jsonrpc_error' ? { error: { code: -32601, message: TOKEN } } : { result };
  const out = JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...reply });
  const session = msg.method === 'initialize' ? { 'mcp-session-id': 'sess-1' } : {};
  if (mode === 'sse') {
    res.writeHead(200, { ...session, 'content-type': 'text/event-stream' });
    // 서버가 먼저 보내는 알림은 건너뛰고, 답이 오면 스트림이 열려 있어도 바로 읽기를 멈춘다.
    res.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message","params":{}}\n\n');
    return void res.write(`event: message\ndata: ${out}\n\n`);
  }
  res
    .writeHead(200, { ...session, 'content-type': mode === 'text' ? 'text/plain' : 'application/json' })
    .end(out);
});
const body = async (req: IncomingMessage) => {
  let s = '';
  for await (const c of req) s += c;
  return s;
};
let URL_MCP = '';

/** 콘솔에 찍힌 모든 줄(토큰이 없는지 본다) */
const logged: string[] = [];
const original = { log: console.log, error: console.error, warn: console.warn };

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  URL_MCP = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  for (const level of ['log', 'error', 'warn'] as const)
    console[level] = (...args: unknown[]) => logged.push(args.map(String).join(' '));
});

after(() => {
  Object.assign(console, original);
  assert.ok(!logged.join('\n').includes(TOKEN), '로그에 토큰이 있다');
  server.closeAllConnections();
  server.close();
});

const failCode = async (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: AppError) => {
      assert.ok(!e.message.includes(TOKEN));
      return e.code;
    },
  );

test('목록 받기: JSON·SSE 답을 읽고 세션·프로토콜·인증 헤더를 보낸다. 설명은 자르고 이름 없는 도구는 뺀다', async () => {
  mock.tools = [READ, WRITE, SAFE, { description: '이름 없음' }];
  for (const mode of ['json', 'sse'] as const) {
    mock.mode = mode;
    mock.seen = [];
    const tools = await listTools(new URL(URL_MCP), { Authorization: headerValue('Authorization', TOKEN) });
    assert.deepEqual(
      tools.map((t) => [t.name, t.readOnlyHint, t.destructiveHint, t.description.length]),
      [
        ['read_wiki', true, undefined, 7],
        ['write.page', undefined, true, 501],
        ['touch', undefined, false, 0],
      ],
    );
    assert.deepEqual(
      mock.seen.map((h) => [h.method, h.authorization, h['mcp-session-id'], h['mcp-protocol-version']]),
      [
        ['initialize', `Bearer ${TOKEN}`, undefined, undefined],
        ['notifications/initialized', `Bearer ${TOKEN}`, 'sess-1', '2025-06-18'],
        ['tools/list', `Bearer ${TOKEN}`, 'sess-1', '2025-06-18'],
      ],
    );
  }
  mock.mode = 'json';
  mock.tools = Array.from({ length: MAX_TOOLS + 20 }, (_, i) => ({ name: `t${i}` }));
  assert.equal((await listTools(new URL(URL_MCP), {})).length, MAX_TOOLS, '상한까지만 둔다');
  mock.tools = [READ, WRITE, SAFE];
});

test('목록 받기 실패: 시간 초과·리다이렉트·401·형식·JSON-RPC 오류·크기. 메시지에 토큰·서버 글이 없다', async () => {
  const url = new URL(URL_MCP);
  const cases: [Mode, string, Parameters<typeof listTools>[2]?][] = [
    ['hang', 'mcp_timeout', { timeoutMs: 200 }],
    ['redirect', 'mcp_redirect'],
    ['unauthorized', 'mcp_status'],
    ['text', 'mcp_bad_response'],
    ['jsonrpc_error', 'mcp_error'],
    ['json', 'mcp_too_large', { maxBytes: 50 }],
  ];
  for (const [mode, code, opts] of cases) {
    mock.mode = mode;
    assert.equal(await failCode(listTools(url, { Authorization: TOKEN }, opts)), code, mode);
  }
  mock.mode = 'json';
  const closed = new URL('http://127.0.0.1:1/mcp');
  assert.equal(await failCode(listTools(closed, {})), 'mcp_unreachable');
});

test('인증 헤더: Authorization에 공백 없는 토큰만 Bearer를 붙인다', () => {
  assert.equal(headerValue('authorization', 'abc'), 'Bearer abc');
  assert.equal(headerValue('Authorization', 'Basic abc'), 'Basic abc');
  assert.equal(headerValue('X-API-Key', 'abc'), 'abc');
});

// --- 권한: 기본값·하한·모르는 도구·붙지 않은 봇

/** listTools가 READ·WRITE·SAFE를 받아 저장한 모양 */
const SAVED = [
  { name: 'read_wiki', description: '', readOnlyHint: true },
  { name: 'write.page', description: '', destructiveHint: true },
  { name: 'touch', description: '', destructiveHint: false },
  { name: 'plain', description: '' },
];
const c1 = (bots: string[]) =>
  connectionKit({ id: 1, name: '위키', url: URL_MCP, headers: {}, tools: SAVED, bots }, 'me');

test('연결 도구 단계: 읽기는 review(하한 always), 지울 수 있으면 ask 하한, 힌트 없음·지우지 않는 쓰기는 review 하한, 모르는 도구는 ask', async () => {
  const calls: GateCall[] = [];
  const p = new ToolPolicy({
    grants: [
      { name: 'mcp__c1__write_page', level: 'always' },
      { name: 'mcp__c1__touch', level: 'always' },
      { name: 'mcp__c1__plain', level: 'always' },
    ],
    agents: { other: { description: 'd', prompt: 'p', grants: [], model: 'sonnet' } },
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return { behavior: 'allow' };
    },
    toolKits: [c1(['me'])],
  });
  for (const t of ['read_wiki', 'write_page', 'touch', 'plain', 'added_later'])
    await p.decide(`mcp__c1__${t}`, { q: 1 });
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level]),
    [
      ['mcp__c1__read_wiki', 'review'],
      ['mcp__c1__write_page', 'ask'],
      ['mcp__c1__touch', 'review'],
      ['mcp__c1__plain', 'review'],
      ['mcp__c1__added_later', 'ask'],
    ],
  );
  assert.match(calls[1]?.note ?? '', /연결 '위키'의 write\.page 도구/);
  assert.match(calls[4]?.note ?? '', /새로 생긴 added_later/);
  // 연결을 고르지 않은 맡은 봇은 그 연결의 도구를 쓸 수 없다.
  assert.equal((await p.decide('mcp__c1__read_wiki', {}, 'other')).behavior, 'deny');
  assert.deepEqual(p.toolsOf('other'), []);
});

test('막은 연결 도구: 다른 봇이 열어 두었어도 막은 봇에서는 묻지 않고 거절한다', async () => {
  const calls: GateCall[] = [];
  const p = new ToolPolicy({
    grants: [{ name: 'mcp__c1__write_page', level: 'block' }],
    agents: { other: { description: 'd', prompt: 'p', grants: [], model: 'sonnet' } },
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return { behavior: 'allow' };
    },
    toolKits: [c1(['me', 'other'])],
  });
  assert.equal((await p.decide('mcp__c1__write_page', {})).behavior, 'deny');
  assert.ok(!p.toolsOf().includes('mcp__c1__write_page'));
  // 열어 둔 맡은 봇은 그대로 승인을 묻는다.
  assert.equal((await p.decide('mcp__c1__write_page', {}, 'other')).behavior, 'allow');
  assert.deepEqual(
    calls.map((c) => [c.tool, c.botId, c.level]),
    [['mcp__c1__write_page', 'other', 'ask']],
  );
});

test('목록에서 빠진 연결 도구: 예전에 바로(always)로 풀었어도 ask로 묻는다. 막은 것은 그대로 막는다', async () => {
  const calls: GateCall[] = [];
  const p = new ToolPolicy({
    grants: [
      { name: 'mcp__c1__gone', level: 'always' },
      { name: 'mcp__c1__gone_blocked', level: 'block' },
    ],
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return { behavior: 'allow' };
    },
    toolKits: [c1(['me'])],
  });
  await p.decide('mcp__c1__gone', {});
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level]),
    [['mcp__c1__gone', 'ask']],
  );
  assert.equal((await p.decide('mcp__c1__gone_blocked', {})).behavior, 'deny');
});

// --- 연결 서비스 도구를 쓴 실행에서 바깥으로 보내는 도구 올리기
const BROWSER_OPEN = 'mcp__browser__browser_open';
/** 브라우저 묶음 흉내. 브라우저 모듈은 이 브랜치에 없어 도구 이름만 같게 둔다. 개인 내용을 읽히지 않는다. */
const browserKit: ToolKit = {
  server: 'browser',
  owns: (t) => t.startsWith('mcp__browser__'),
  withDefaults: (grants) => [...grants],
  openTools: () => [BROWSER_OPEN],
  check: () => undefined,
  build: () => ({ type: 'http', url: 'http://127.0.0.1:1/' }),
};
const EGRESS = ['WebFetch', 'WebSearch', BROWSER_OPEN];

/** 바깥으로 보내는 도구를 always로 둔 정책. gate는 받은 호출을 남기고 answer대로 답한다. */
function egressPolicy(answer: (call: GateCall) => 'allow' | 'deny' = () => 'allow') {
  const calls: GateCall[] = [];
  const p = new ToolPolicy({
    grants: [
      ...EGRESS.map((name) => ({ name, level: 'always' as const })),
      { name: 'Read', level: 'always' },
      { name: 'mcp__c1__read_wiki', level: 'always' },
      { name: 'mcp__c1__plain', level: 'review' },
      { name: 'mcp__c1__write_page', level: 'block' },
    ],
    agents: {
      helper: {
        description: 'd',
        prompt: 'p',
        grants: [{ name: 'mcp__c1__read_wiki', level: 'always' }],
        model: 'sonnet',
      },
    },
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return answer(call) === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: 'no' };
    },
    toolKits: [c1(['me', 'helper']), browserKit],
  });
  return { p, calls };
}

test('연결 서비스 도구를 쓰기 전에는 바깥으로 보내는 도구가 always 그대로 확인 없이 쓴다', async () => {
  const { p, calls } = egressPolicy();
  for (const t of EGRESS)
    assert.equal((await p.decide(t, { url: 'https://example.com/' })).behavior, 'allow');
  assert.deepEqual(calls, []);
});

test('연결 서비스 도구를 바로(always) 쓴 뒤로는 바깥으로 보내는 도구를 review로 묻고 까닭을 붙인다', async () => {
  const { p, calls } = egressPolicy();
  assert.equal((await p.decide('mcp__c1__read_wiki', {})).behavior, 'allow');
  assert.equal(calls.length, 0, '연결 도구 자체는 always라 묻지 않는다');
  for (const t of EGRESS) assert.equal((await p.decide(t, { query: '메일 내용' })).behavior, 'allow');
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level]),
    EGRESS.map((t) => [t, 'review']),
  );
  for (const c of calls) {
    assert.ok(c.note?.includes(PRIVATE_READ_NOTE), `${c.tool}의 승인 카드에 까닭이 붙는다`);
    assert.equal(c.reason, PRIVATE_READ_NOTE, `${c.tool}의 검토 모델에게 까닭을 알린다`);
  }
  // 바깥으로 보내지 않는 도구는 그대로 바로 쓴다.
  assert.equal((await p.decide('Read', { file_path: '/tmp/a' })).behavior, 'allow');
  assert.equal(calls.length, EGRESS.length);
});

test('올릴 때 느슨하게 바꾸지 않는다: block은 그대로 막고 ask는 ask로 묻는다', async () => {
  const calls: GateCall[] = [];
  const p = new ToolPolicy({
    grants: [
      { name: 'WebFetch', level: 'block' },
      { name: 'WebSearch', level: 'ask' },
      { name: 'mcp__c1__read_wiki', level: 'always' },
    ],
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return { behavior: 'allow' };
    },
    toolKits: [c1(['me'])],
  });
  await p.decide('mcp__c1__read_wiki', {});
  assert.equal((await p.decide('WebFetch', { url: 'https://example.com/' })).behavior, 'deny');
  await p.decide('WebSearch', { query: 'q' });
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level]),
    [['WebSearch', 'ask']],
  );
  assert.ok(calls[0]?.note?.includes(PRIVATE_READ_NOTE));
});

test('거절된 연결 도구 호출은 읽은 것이 없으니 올리지 않고, 검토·승인으로 허용되면 올린다', async () => {
  let allowConnection = false;
  const { p, calls } = egressPolicy((c) =>
    c.tool.startsWith('mcp__c1__') && !allowConnection ? 'deny' : 'allow',
  );
  // 막은 도구(block)와 검토에서 거절된 도구(review)는 표시하지 않는다.
  assert.equal((await p.decide('mcp__c1__write_page', {})).behavior, 'deny');
  assert.equal((await p.decide('mcp__c1__plain', {})).behavior, 'deny');
  assert.equal((await p.decide('WebFetch', { url: 'https://example.com/' })).behavior, 'allow');
  assert.deepEqual(
    calls.map((c) => c.tool),
    ['mcp__c1__plain'],
    'WebFetch는 묻지 않았다',
  );
  // 같은 도구가 검토로 허용되면 그 뒤 WebFetch는 review로 묻는다.
  allowConnection = true;
  assert.equal((await p.decide('mcp__c1__plain', {})).behavior, 'allow');
  await p.decide('WebFetch', { url: 'https://example.com/' });
  assert.deepEqual([calls.at(-1)?.tool, calls.at(-1)?.level], ['WebFetch', 'review']);
});

test('표시는 실행(정책)마다: 맡은 봇이 읽어도 그 실행 전체에 걸리고, 새 실행은 처음부터 시작한다', async () => {
  const first = egressPolicy();
  assert.equal((await first.p.decide('mcp__c1__read_wiki', {}, 'helper')).behavior, 'allow');
  await first.p.decide('WebSearch', { query: 'q' });
  assert.deepEqual(
    first.calls.map((c) => [c.tool, c.level]),
    [['WebSearch', 'review']],
    '맡은 봇이 읽은 내용은 비서에게 돌아오므로 비서의 WebSearch도 올린다',
  );
  const next = egressPolicy();
  for (const t of EGRESS) assert.equal((await next.p.decide(t, {})).behavior, 'allow');
  assert.deepEqual(next.calls, [], '새 실행은 올리지 않는다');
});

test('실행 옵션: 붙은 봇이 있으면 http 서버로 넘기고, 아무도 못 쓰는 도구는 모델에게서 뺀다', async () => {
  let options: Options = {};
  const q = ((a: { options: Options }) => {
    options = a.options;
    return (async function* () {})();
  }) as unknown as typeof query;
  const run = async (grants: { name: string; level: 'block' }[], bots: string[]) => {
    const opts = { prompt: 'p', systemPrompt: 's', model: 'sonnet', grants, cwd: '/tmp' };
    for await (const _ of new SdkRunner(q).run({ ...opts, toolKits: [c1(bots)] })) {
      // 이벤트 없음
    }
  };
  await run([{ name: 'mcp__c1__write_page', level: 'block' }], ['me']);
  assert.deepEqual(options.mcpServers, { c1: { type: 'http', url: URL_MCP, headers: {} } });
  assert.deepEqual(options.disallowedTools, ['mcp__c1__write_page']);
  await run([], ['someone']);
  assert.equal(options.mcpServers, undefined, '붙은 봇이 없으면 넘기지 않는다');
});

// --- 앱 전체: 만들기·다시 받기·봇 설정·실행에 넘기기·토큰 미노출

test('앱: 만들 때·다시 받을 때 목록을 저장하고, 켜진 내 연결만 토큰 헤더와 함께 실행에 넘긴다', async () => {
  const key = randomBytes(32);
  const db = openDb(':memory:');
  const config = {
    ...loadConfig({ SIGNUP_CODE: 'signup-code-123456' }),
    dataDir: ':memory:',
    secretsKey: key,
    mcpAllowHttp: true,
    mcpAllowPrivateHosts: ['127.0.0.1'],
  };
  const runs: Options[] = [];
  const decisions: unknown[] = [];
  let toolCall: { name: string; input: Record<string, unknown> } | undefined;
  const q = ((a: { prompt: string; options: Options }) => {
    runs.push(a.options);
    assert.ok(!JSON.stringify([a.prompt, a.options.systemPrompt]).includes(TOKEN), '프롬프트에 토큰');
    return (async function* () {
      const call = toolCall;
      toolCall = undefined;
      if (call) {
        const hook = a.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
        const input = {
          hook_event_name: 'PreToolUse',
          tool_use_id: 'u1',
          tool_name: call.name,
          tool_input: call.input,
        };
        decisions.push(await hook(input as never, 'u1', { signal: new AbortController().signal }));
      }
      const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 };
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '끝',
        session_id: 's',
        usage,
      } as never;
    })();
  }) as unknown as typeof query;
  const app = createApp(config, db, new SdkRunner(q));
  const signup = async (email: string) =>
    (await app.accounts.signup({ email, password: 'password-1', signupCode: config.signupCode })).user;
  const [me, other] = [await signup('me@example.invalid'), await signup('other@example.invalid')];
  const s = app.scope(me);

  const made = await s.connections.create({ name: '위키', url: URL_MCP, auth: { token: TOKEN } });
  assert.equal(made.toolsError, null);
  assert.deepEqual(
    made.connection.tools?.map((t) => t.name),
    ['read_wiki', 'write.page', 'touch'],
  );
  const id = made.connection.id;
  mock.tools = [READ];
  assert.deepEqual(
    (await s.connections.refresh(id)).connection.tools?.map((t) => t.name),
    ['read_wiki'],
  );
  mock.mode = 'unauthorized';
  const failed = await s.connections.refresh(id);
  assert.deepEqual([failed.toolsError?.code, failed.connection.tools?.length], ['mcp_status', 1]);
  mock.mode = 'json';
  mock.tools = [READ, WRITE, SAFE];
  await s.connections.refresh(id);

  // 봇 도구 설정: 받아 둔 연결 도구만, 하한 이상으로.
  const set = (level: string, name = `mcp__c${id}__write_page`) =>
    failCode(
      Promise.resolve().then(() => s.bots.update('researcher', { tools: [{ name, level } as never] })),
    );
  assert.equal(await set('always'), 'below_floor');
  assert.equal(await set('ask'), 'ok');
  // 지우지 않는다고만 밝힌 도구는 review까지만 풀 수 있다.
  assert.equal(await set('always', `mcp__c${id}__touch`), 'below_floor');
  assert.equal(await set('review', `mcp__c${id}__touch`), 'ok');
  assert.equal(await set('always', `mcp__c${id}__read_wiki`), 'ok');
  // 지운 연결·목록에서 빠진 도구는 오류 없이 뺀다.
  assert.equal(await set('ask', 'mcp__c999__read_wiki'), 'ok');
  assert.deepEqual(s.bots.get('researcher')?.tools, []);

  // 남의 연결(다른 회원이 같은 봇 id에 붙임)과 꺼진 연결은 넘기지 않는다.
  const so = app.scope(other);
  const theirs = (await so.connections.create({ name: '남', url: URL_MCP })).connection.id;
  so.connections.setBotConnections('researcher', [theirs]);
  const off = (await s.connections.create({ name: '꺼짐', url: URL_MCP })).connection.id;
  s.connections.update(off, { enabled: false });
  s.connections.setBotConnections('researcher', [id, off]);

  const events: unknown[] = [];
  toolCall = { name: `mcp__c${id}__write_page`, input: { title: '새 글' } };
  await s.chat.send(
    '위키에 써 줘',
    (e) => {
      events.push(e);
      if (e.type === 'approval' && e.approval.status === 'pending') s.approvals.decide(e.approval.id, false);
    },
    'researcher',
  );
  const opts = runs.find((o) => o.mcpServers) as Options;
  // 루틴·묻기·스킬 도구 서버와 함께 이 연결 하나만 넘긴다(작업 도구는 개발자 봇만 기본으로 받아 리서처에게는 없다).
  assert.deepEqual(Object.keys(opts.mcpServers ?? {}), ['routines', 'asks', 'skills', `c${id}`]);
  assert.deepEqual(opts.mcpServers?.[`c${id}`], {
    type: 'http',
    url: URL_MCP,
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  // 승인 카드에 어느 연결의 어떤 도구를 어떤 입력으로 부르는지 보이고, 거절하면 도구를 쓰지 않는다.
  const [card] = s.approvals.list();
  assert.deepEqual(
    [card?.tool, card?.input, card?.status],
    [`mcp__c${id}__write_page`, { title: '새 글' }, 'denied'],
  );
  assert.match(card?.reason ?? '', /연결 '위키'의 write\.page 도구/);
  assert.equal(
    (decisions[0] as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput
      .permissionDecision,
    'deny',
  );

  // 비서가 맡을 수 있는 봇의 연결도 넘기되, 비서 자신은 그 도구를 쓸 수 없다. 맡을 개발자 봇의 작업 도구 서버도 넘긴다.
  await s.chat.send('정리해 줘');
  const last = runs.filter((o) => o.agents).at(-1) as Options;
  assert.deepEqual(Object.keys(last.mcpServers ?? {}), ['routines', 'asks', 'skills', 'jobs', `c${id}`]);
  assert.ok(last.agents?.researcher?.tools?.includes(`mcp__c${id}__read_wiki`));
  const hook = last.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  const asMain = { hook_event_name: 'PreToolUse', tool_use_id: 'u9', tool_name: `mcp__c${id}__read_wiki` };
  const out = (await hook({ ...asMain, tool_input: {} } as never, 'u9', {
    signal: new AbortController().signal,
  })) as { hookSpecificOutput: { permissionDecision: string } };
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');

  // 키가 바뀌어 토큰을 풀 수 없으면 그 연결만 빼고 로그에는 이름만 남긴다.
  const rekeyed = new ConnectionStore(db, me.id, new Vault(db, randomBytes(32)), {
    allowHttp: true,
    allowPrivateHosts: ['127.0.0.1'],
  });
  assert.deepEqual(await rekeyed.forRun(['researcher']), []);
  assert.match(logged.join('\n'), /연결 '위키'\(#\d+\)을 이번 실행에서 뺐어요: secrets_key_mismatch/);

  // 토큰은 이벤트·DB 기록(봉인한 비밀 말고)에 없다.
  assert.ok(!JSON.stringify(events).includes(TOKEN), '이벤트에 토큰');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  for (const { name } of tables.filter((t) => !['secrets', 'user_keys'].includes(t.name)))
    assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ${name}`).all()).includes(TOKEN), `${name}에 토큰`);
});

test('원격 연결 도구도 바깥으로 보낸다: 개인 내용을 읽은 뒤에는 always여도 review로 묻는다', async () => {
  assert.equal(c1(['me']).sendsOut, true, '원격 MCP 연결 도구는 입력이 바깥 서버로 나간다');
  const { p, calls } = egressPolicy();
  assert.equal((await p.decide('mcp__c1__read_wiki', { q: '처음' })).behavior, 'allow');
  assert.equal(calls.length, 0, '읽기 전에는 always 그대로');
  // 같은 원격 검색 도구라도 개인 내용을 읽은 뒤에는 검색어에 그 내용이 실릴 수 있어 묻는다.
  assert.equal((await p.decide('mcp__c1__read_wiki', { q: '메일 속 문구' })).behavior, 'allow');
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level, c.reason]),
    [['mcp__c1__read_wiki', 'review', PRIVATE_READ_NOTE]],
  );
});

test('이어 가는 대화: 앞 실행의 표시를 받으면 처음부터 올리고, 처음 읽을 때만 한 번 알린다', async () => {
  const calls: GateCall[] = [];
  let told = 0;
  const p = new ToolPolicy({
    grants: [
      { name: 'WebSearch', level: 'always' },
      { name: 'mcp__c1__read_wiki', level: 'always' },
    ],
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return { behavior: 'allow' };
    },
    toolKits: [c1(['me'])],
    readPrivate: true,
    onReadPrivate: () => told++,
  });
  await p.decide('WebSearch', { query: '메일 속 문구' });
  assert.deepEqual([calls[0]?.tool, calls[0]?.level], ['WebSearch', 'review']);
  assert.equal(told, 0, '이미 표시된 대화는 다시 알리지 않는다');
  let first = 0;
  const fresh = new ToolPolicy({
    grants: [{ name: 'mcp__c1__read_wiki', level: 'always' }],
    cwd: '/tmp',
    toolKits: [c1(['me'])],
    onReadPrivate: () => first++,
  });
  await fresh.decide('mcp__c1__read_wiki', {});
  // 두 번째 호출은 원격 도구라 review로 올라가고, 확인할 곳이 없어 거절된다. 알림은 늘지 않는다.
  assert.equal((await fresh.decide('mcp__c1__read_wiki', {})).behavior, 'deny');
  assert.equal(first, 1, '처음 읽을 때 한 번만 알린다');
});
