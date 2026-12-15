import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { type GateCall, ToolPolicy } from '../src/adapters/claude/runner.ts';
import { AppError } from '../src/core/errors.ts';
import { openDb } from '../src/infra/db.ts';
import { ApprovalService } from '../src/modules/approvals/service.ts';
import { BROWSER_TOOLS as T, TOOL_RULES } from '../src/modules/bots/permissions.ts';
import { BotRegistry, botOptions } from '../src/modules/bots/registry.ts';
import {
  type BrowserLimits,
  BrowserManager,
  originOf,
  PASSWORD_DENY,
  type RefItem,
  targetText,
  UNCHECKED_DENY,
} from '../src/modules/browser/manager.ts';
import { UrlGuard } from '../src/modules/browser/proxy.ts';
import {
  type BrowserToolContext,
  browserToolKit,
  browserTools,
  checkBrowserCall,
  describeBrowserCall,
  withBrowserGrants,
} from '../src/modules/browser/tools.ts';
import { ChatService } from '../src/modules/chat/service.ts';
import { Store } from '../src/modules/messages/store.ts';
import { RunStore } from '../src/modules/runs/store.ts';
import { FakeRunner } from './fake-runner.ts';

/** 요청을 기록하는 로컬 서버 */
async function site(handler: (req: http.IncomingMessage, res: http.ServerResponse, port: number) => void) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.headers.host?.split(':')[0]}${req.url}`);
    handler(req, res, port);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return { port, hits, close: () => new Promise((r) => server.close(r)) };
}

/** 마지막 읽기에 이 요소들이 있는 가짜 브라우저와 그 도구 묶음 */
function fakeKit(items: RefItem[]) {
  const peeked: string[] = [];
  const refOf = (ref: string) => {
    const item = items.find((i) => i.ref === ref);
    return item && { url: 'https://shop.example/cart', item, snap: 's1' };
  };
  const manager = {
    peek: (_u: number, bot: string) => peeked.push(bot) && { refOf },
  } as unknown as BrowserManager;
  const ctx: BrowserToolContext = { manager, userId: 1, botId: 'assistant' };
  return { ctx, peeked, kit: browserToolKit(ctx) };
}
const item = (ref: string, name: string, more: Partial<RefItem> = {}): RefItem => ({
  ...{ ref, name, role: 'button', password: false, editable: false },
  ...more,
});
const ITEMS = [
  item('e1', '결제하기', { near: '합계 39,000원' }),
  item('e2', '검색어', { role: 'textbox', editable: true }),
  item('e3', '비밀번호', { role: 'textbox', editable: true, password: true }),
  item('e4', '메모', { role: 'textbox', editable: true, password: null }),
];
const denyOf = (r: unknown) => (r as { deny: string }).deny;

test('검사: 모든 호출에 부른 봇을 채우고, 누르기·입력은 지금 주소와 요소 설명을 붙인다. 모르는 번호·비밀번호 칸·입력칸 아닌 곳은 거절', () => {
  const { ctx, peeked } = fakeKit(ITEMS);
  assert.equal(checkBrowserCall(ctx, 'WebFetch', {}, 'assistant'), undefined);
  assert.deepEqual(
    checkBrowserCall(ctx, T.open, { url: 'https://a.example', bot: 'developer' }, 'assistant'),
    {
      input: { url: 'https://a.example', bot: 'assistant' },
    },
  );
  assert.deepEqual(checkBrowserCall(ctx, T.click, { ref: 'e1' }, 'researcher'), {
    input: {
      ...{ ref: 'e1', bot: 'researcher', page: 'https://shop.example/cart' },
      target: '버튼 "결제하기" (주변 글: 합계 39,000원)',
      snap: 's1',
    },
  });
  assert.deepEqual(peeked, ['assistant', 'researcher'], '맡은 봇이 부르면 그 봇의 브라우저를 본다');
  assert.match(denyOf(checkBrowserCall(ctx, T.click, { ref: 'e9' }, 'a')), /browser_read/);
  assert.match(denyOf(checkBrowserCall(ctx, T.click, { ref: 1 }, 'a')), /browser_read/);
  assert.equal(denyOf(checkBrowserCall(ctx, T.type, { ref: 'e3', text: 'pw' }, 'a')), PASSWORD_DENY);
  assert.match(denyOf(checkBrowserCall(ctx, T.type, { ref: 'e1', text: 'x' }, 'a')), /입력칸이 아니에요/);
  assert.ok('input' in (checkBrowserCall(ctx, T.type, { ref: 'e2', text: '날씨' }, 'a') ?? {}));
  // 비밀번호 칸인지 확인하지 못한 칸은 입력값이 검토·승인 카드로 가기 전에 거절한다.
  assert.equal(denyOf(checkBrowserCall(ctx, T.type, { ref: 'e4', text: 'secret' }, 'a')), UNCHECKED_DENY);
});

test('검사: 아이디·비밀번호가 든 주소는 검토·승인 카드보다 먼저 거절하고, 거절 글에 주소를 넣지 않는다', () => {
  const { ctx } = fakeKit(ITEMS);
  for (const url of ['https://me:hunter2@a.example/', 'https://me@a.example/', 'file:///etc/passwd', 42]) {
    const deny = denyOf(checkBrowserCall(ctx, T.open, { url }, 'a'));
    assert.ok(deny, String(url));
    assert.ok(!deny.includes('hunter2') && !deny.includes('me@'), deny);
  }
  assert.match(
    denyOf(checkBrowserCall(ctx, T.open, { url: 'https://me:hunter2@a.example/' }, 'a')),
    /아이디·비밀번호/,
  );
});

test('단계: 브라우저 도구는 적지 않아도 모든 봇이 기본으로 쓰고, 열기를 봇마다 바로로 풀 수 있고, 누르기·입력은 review로 승인 카드에 페이지·요소를 보인다', async () => {
  const calls: GateCall[] = [];
  const policy = new ToolPolicy({
    // 누르기 always는 하한(review)보다 느슨해서 review로 올린다.
    grants: [
      { name: T.open, level: 'always' },
      { name: T.click, level: 'always' },
      { name: T.type, level: 'review' },
    ],
    cwd: '/tmp',
    toolKits: [fakeKit(ITEMS).kit],
    gate: async (c) => {
      calls.push(c);
      return { behavior: 'allow' };
    },
  });
  assert.deepEqual(
    policy.toolsOf().sort(),
    Object.values(T).sort(),
    '적지 않은 브라우저 도구도 기본 단계로 열린다',
  );
  assert.deepEqual(await policy.decide(T.open, { url: 'https://a.example' }), {
    behavior: 'allow',
    updatedInput: { url: 'https://a.example', bot: 'assistant' },
  });
  assert.equal(calls.length, 0, '열기는 확인 없이');
  await policy.decide(T.click, { ref: 'e1' });
  assert.equal(calls[0]?.level, 'review');
  assert.match(calls[0]?.note ?? '', /https:\/\/shop\.example\/cart에서 버튼 "결제하기"/);
  await policy.decide(T.type, { ref: 'e2', text: '서울 날씨', submit: true });
  assert.match(calls[1]?.note ?? '', /입력칸 "검색어"에 "서울 날씨"을\(를\) 입력하고 제출/);
  assert.deepEqual(await policy.decide(T.type, { ref: 'e3', text: 's' }), {
    behavior: 'deny',
    message: PASSWORD_DENY,
  });
  assert.equal(calls.length, 2, '비밀번호 칸은 묻지도 않고 거절');
  assert.equal(
    (await policy.decide(T.read, {})).behavior,
    'allow',
    '적지 않은 읽기도 기본 단계(always)로 바로',
  );
  assert.equal(calls.length, 2, '읽기는 묻지 않는다');
});

test('누르기 검토: 가벼운 모델이 ASK거나 답하지 못하면 승인 카드로 올리고, 카드에 페이지·요소 설명이 붙는다', async () => {
  for (const [reply, reason] of [
    ['ASK', /검토 모델이 사용자 확인이 필요하다고/],
    ['error', /검토 모델이 답하지 못해서/],
  ] as const) {
    const db = openDb(':memory:');
    const approvals = new ApprovalService(db, 1);
    const runner = new FakeRunner();
    const runs = new RunStore(db, 1);
    const opts = { model: 'sonnet', cwd: '/tmp', userName: '상훈', timezone: 'UTC', lightModel: 'haiku' };
    const chat = new ChatService(new Store(db, 1), runner, { ...opts, runs, approvals });
    const orig = runner.next;
    const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 };
    runner.next = (o, n) => {
      if (o.model !== 'haiku') return orig(o, n);
      if (reply === 'error') return [{ type: 'error', message: '시간 초과' }];
      return [{ type: 'done', sessionId: 's', text: reply, model: 'haiku', costUsd: 0, usage }];
    };
    const input = {
      ref: 'e1',
      bot: 'assistant',
      page: 'https://shop.example/cart',
      target: '버튼 "결제하기"',
    };
    const note = '브라우저: https://shop.example/cart에서 버튼 "결제하기"을(를) 누르려고 해요.';
    runner.gateCall = { tool: T.click, input, level: 'review', note };
    let card = '';
    await chat.send('결제해 줘', (e) => {
      if (e.type !== 'approval' || e.approval.status !== 'pending') return;
      card = e.approval.reason;
      approvals.decide(e.approval.id, false);
    });
    assert.ok(card.startsWith(note), card);
    assert.match(card, reason);
    assert.match(
      runner.calls.find((c) => c.model === 'haiku')?.prompt ?? '',
      /결제하기/,
      '검토 모델도 요소를 본다',
    );
    assert.equal(runner.decisions[0]?.behavior, 'deny', '사용자가 거절');
  }
});

test('봇 설정: 기본 봇 설정에는 브라우저 도구가 적혀 있지 않고, 편집 화면 선택지에 한국어 이름이 있다. 열기 기본은 review, 누르기를 always로 둘 수 없다', () => {
  const bots = new BotRegistry(openDb(':memory:'), 1);
  for (const b of bots.list()) assert.ok(!b.tools.some((g) => g.name.startsWith('mcp__browser__')), b.id);
  const options = botOptions().tools.filter((t) => t.name.startsWith('mcp__browser__'));
  assert.equal(options.length, 9);
  const click = options.find((t) => t.name === T.click);
  assert.deepEqual([click?.label, click?.default, click?.floor], ['브라우저 누르기', 'review', 'review']);
  // 열기는 기본 review(주소에 읽은 내용을 실어 내보내는지 가벼운 모델이 본다), 사용자가 봇마다 바로로 풀 수 있다.
  const open = options.find((t) => t.name === T.open);
  assert.deepEqual([open?.default, open?.floor], ['review', 'always']);
  const below = { tools: [{ name: T.click, level: 'always' as const }] };
  assert.throws(
    () => bots.update('researcher', below),
    (e: AppError) => e.code === 'below_floor',
  );
});

test('기본으로 열림: 적지 않은 브라우저 도구는 모든 봇에서 기본 단계로 열리고, block으로 끈 것은 막히며 하한보다 느슨하면 올린다', () => {
  const open = withBrowserGrants([]);
  assert.equal(open.length, Object.values(T).length);
  for (const g of open) assert.equal(g.level, TOOL_RULES[g.name]?.default, g.name);
  const set = withBrowserGrants([
    { name: T.click, level: 'always' },
    { name: T.type, level: 'block' },
    { name: 'WebSearch', level: 'always' },
  ]);
  const level = (n: string) => set.find((g) => g.name === n)?.level;
  assert.equal(level(T.click), 'review', '하한(review)으로 올린다');
  assert.equal(level(T.type), 'block', '사용자가 끈 도구는 막힌다');
  assert.equal(level(T.read), 'always');
  assert.equal(level('WebSearch'), 'always', '다른 도구는 그대로');
  assert.equal(set.filter((g) => g.name.startsWith('mcp__browser__')).length, Object.values(T).length);
});

test('승인 카드: 열기는 열려는 주소를 보여 준다', () => {
  assert.equal(
    describeBrowserCall(T.open, { url: 'https://a.example/q?x=1', bot: 'assistant' }),
    '브라우저: https://a.example/q?x=1 페이지를 열려고 해요.',
  );
});

/** 도구가 매니저에 한 일을 기록하는 가짜 매니저. 열린 브라우저는 open이 성공해야 생긴다. */
function recordingTools() {
  const calls: string[] = [];
  let opened: { open: (u: URL) => Promise<string>; closed: boolean } | undefined;
  const profile = {
    closed: false,
    open: async (u: URL) => `열림 ${u.href}`,
    read: async () => '읽음',
  };
  const manager = {
    check: async (u: unknown) => {
      calls.push(`check ${String(u)}`);
      if (String(u).includes('127.0.0.1'))
        throw new AppError('forbidden', 'private_address', '내부망·사설 주소라 열 수 없어요.');
      return new URL(String(u));
    },
    session: async (_u: number, bot: string) => {
      calls.push(`session ${bot}`);
      opened = profile;
      return profile;
    },
    peek: (_u: number, bot: string) => {
      calls.push(`peek ${bot}`);
      return opened;
    },
  } as unknown as BrowserManager;
  const tools = browserTools({ manager, userId: 1, botId: 'assistant' });
  const call = async (name: string, args: Record<string, unknown>) => {
    const t = tools.find((x) => x.name === name);
    assert.ok(t, name);
    const r = await t.handler(args as never, {});
    return { isError: r.isError ?? false, text: (r.content[0] as { text?: string }).text ?? '' };
  };
  return { calls, call };
}

test('도구: 열기는 주소를 먼저 검사해 막히면 브라우저를 띄우지 않고, 나머지 도구는 열린 브라우저가 없으면 띄우지 않고 안내한다', async () => {
  const { calls, call } = recordingTools();
  const blocked = await call('browser_open', { url: 'http://127.0.0.1/health', bot: 'assistant' });
  assert.deepEqual(
    [blocked.isError, calls],
    [true, ['check http://127.0.0.1/health']],
    '막힌 주소는 띄우기 전에 거절',
  );
  for (const [name, args] of [
    ['browser_read', {}],
    ['browser_click', { ref: 'e1' }],
    ['browser_type', { ref: 'e2', text: '날씨' }],
    ['browser_scroll', { direction: 'down' }],
    ['browser_screenshot', {}],
  ] as const) {
    calls.length = 0;
    const r = await call(name, { ...args, bot: 'assistant' });
    assert.equal(r.isError, true, name);
    assert.match(r.text, /열린 브라우저가 없어요\. browser_open/, name);
    assert.deepEqual(calls, ['peek assistant'], `${name}은 새 브라우저를 띄우지 않는다`);
  }
  calls.length = 0;
  const ok = await call('browser_open', { url: 'https://a.example/', bot: 'assistant' });
  assert.deepEqual([ok.isError, ok.text], [false, '열림 https://a.example/']);
  assert.deepEqual(calls, ['check https://a.example/', 'session assistant'], '검사를 통과해야 띄운다');
  assert.deepEqual(await call('browser_read', { bot: 'assistant' }), { isError: false, text: '읽음' });
  assert.equal((await call('browser_read', {})).isError, true, '검사를 거치지 않은 호출은 거절');
});

/** Chromium 대신 쓰는 가짜 브라우저 묶음(BrowserContext의 쓰는 부분만) */
function fakeContext(pages: { close: () => Promise<void> }[] = []) {
  const handlers = new Map<string, () => void>();
  const state = { closed: false };
  const context = {
    setDefaultNavigationTimeout() {},
    setDefaultTimeout() {},
    on: (event: string, cb: () => void) => handlers.set(event, cb),
    pages: () => pages,
    close: async () => {
      state.closed = true;
    },
  };
  return { context, state, emit: (event: string) => handlers.get(event)?.() };
}
function fakeManager(limits: Partial<BrowserLimits> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-browser-fake-'));
  const manager = new BrowserManager({ root, limits, guard: new UrlGuard() });
  return { manager, rm: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('종료: closeAll은 띄우는 중인 브라우저를 기다려 닫고, 시작된 뒤에는 새 브라우저를 띄우지 않는다', async (t) => {
  let launched!: (c: unknown) => void;
  const started = new Promise<void>((ready) => {
    t.mock.method(
      chromium,
      'launchPersistentContext',
      () =>
        new Promise((r) => {
          launched = r;
          ready();
        }),
    );
  });
  const fake = fakeContext();
  const { manager, rm } = fakeManager();
  try {
    const opening = manager.session(1, 'assistant');
    await started;
    const closing = manager.closeAll();
    launched(fake.context);
    await closing;
    assert.equal(fake.state.closed, true, '띄우는 중이던 브라우저도 닫는다');
    assert.equal(manager.openCount, 0);
    await assert.rejects(opening, (e: AppError) => e.code === 'shutting_down');
    await assert.rejects(manager.session(1, 'other'), (e: AppError) => e.code === 'shutting_down');
  } finally {
    await manager.closeAll();
    rm();
  }
});

test('다시 열기: 같은 프로필을 닫는 중이면 Chromium이 다 닫힌 뒤에 새로 띄운다. closeAll도 닫기를 기다린다', async (t) => {
  let finishClose!: () => void;
  const order: string[] = [];
  const first = fakeContext();
  first.context.close = () =>
    new Promise<void>((r) => {
      order.push('close start');
      finishClose = () => {
        order.push('close end');
        first.state.closed = true;
        r();
      };
    });
  const second = fakeContext();
  let n = 0;
  t.mock.method(chromium, 'launchPersistentContext', async () => {
    order.push(`launch ${++n}`);
    return n === 1 ? first.context : second.context;
  });
  const { manager, rm } = fakeManager();
  try {
    const a = await manager.session(1, 'assistant');
    void a.close();
    const reopening = manager.session(1, 'assistant');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, ['launch 1', 'close start'], '닫기가 끝나기 전에는 띄우지 않는다');
    finishClose();
    const b = await reopening;
    assert.notEqual(a, b);
    assert.deepEqual(order, ['launch 1', 'close start', 'close end', 'launch 2']);
  } finally {
    await manager.closeAll();
    rm();
  }
});

test('탭 상한: 오래된 탭 닫기가 실패해도 처리되지 않은 거절이 생기지 않는다', async (t) => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  const failing = () => ({ close: () => Promise.reject(new Error('Target page has been closed')) });
  const fake = fakeContext([failing(), failing(), { close: async () => {} }]);
  t.mock.method(chromium, 'launchPersistentContext', async () => fake.context);
  const { manager, rm } = fakeManager({ maxTabs: 1 });
  try {
    await manager.session(1, 'assistant');
    fake.emit('page');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await manager.closeAll();
    rm();
  }
});

// ---- 실제 브라우저(Chromium)를 띄우는 테스트. 이 컴퓨터에 브라우저가 없으면 건너뛴다. ----
const hasBrowser = await chromium.launch().then(
  (b) => b.close().then(() => true),
  () => false,
);
const real = { skip: hasBrowser ? false : 'Chromium이 없어서 건너뜀(npx playwright install chromium)' };

function managerOf(limits: Partial<BrowserLimits> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-browser-'));
  const manager = new BrowserManager({
    root,
    limits,
    guard: new UrlGuard({ allowPrivateHosts: ['127.0.0.1'] }),
  });
  const done = async () => {
    await manager.closeAll();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return {
    root,
    manager,
    done,
    url: (port: number, p: string) => manager.check(`http://127.0.0.1:${port}${p}`),
  };
}
const html = (res: http.ServerResponse, body: string, headers: http.OutgoingHttpHeaders = {}) =>
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);

test('실제 브라우저: 리다이렉트·하위 요청·fetch로 내부 주소에 가지 못한다', real, async () => {
  const s = await site((req, res, port) => {
    if (req.url !== '/redir')
      return html(
        res,
        `<img src="http://localhost:${port}/img"><script>fetch('http://localhost:${port}/f')</script>본문`,
      );
    res.writeHead(302, { location: `http://localhost:${port}/secret` }).end();
  });
  const b = managerOf();
  try {
    const p = await b.manager.session(1, 'assistant');
    assert.match(await p.open(await b.url(s.port, '/page')), /본문/);
    await assert.rejects(
      p.open(await b.url(s.port, '/redir')),
      (e: AppError) => e.code === 'private_address',
    );
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(s.hits, ['127.0.0.1/page', '127.0.0.1/redir'], 'localhost 요청은 하나도 닿지 않는다');
  } finally {
    await b.done();
    await s.close();
  }
});

test(
  '실제 브라우저: 읽기는 번호를 붙이고 글자 수 상한을 지킨다. 누르기·입력(제출)이 동작하고 비밀번호 칸은 실행 때도 거절',
  real,
  async () => {
    const s = await site((req, res) => {
      const q = new URL(req.url ?? '/', 'http://x').searchParams.get('q');
      if (q) return html(res, `검색 결과: ${q}`);
      if (req.url === '/next') return html(res, '다음 페이지');
      if (req.url === '/long') return html(res, `<p>${'긴 글 '.repeat(500)}</p>${'<p>줄</p>'.repeat(500)}`);
      const form = '<input name=q placeholder="검색어"><input type=password name=pw><button>검색</button>';
      html(res, `<form action="/s">${form}</form><a href="/next">다음</a>`);
    });
    const b = managerOf({ maxReadChars: 3000 });
    try {
      const p = await b.manager.session(1, 'assistant');
      await p.open(await b.url(s.port, '/long'));
      const long = await p.read();
      assert.ok(long.length < 3050 && long.includes('3000자까지'), `읽기 ${long.length}자`);
      await p.open(await b.url(s.port, '/'));
      const read = await p.read();
      const ref = (re: RegExp) =>
        read
          .split('\n')
          .find((l) => re.test(l))
          ?.match(/\[ref=(\w+)\]/)?.[1] ?? '';
      const [q, pw] = [/textbox "검색어"/, /textbox \[ref/].map(ref);
      assert.ok(q && ref(/link "다음"/) && ref(/button "검색"/), read);
      assert.equal(p.refOf(pw)?.item.password, true);
      assert.match(read, /textbox \[ref=\w+\] \(비밀번호 칸: 입력 불가\)/);
      const tgt = (r: string) => targetText(p.refOf(r)?.item as RefItem);
      const sn = (r: string) => p.refOf(r)?.snap ?? '';
      await assert.rejects(p.type(pw, tgt(pw), sn(pw), 'pw', false), (e: AppError) => e.code === 'password');
      assert.match(await p.type(q, tgt(q), sn(q), '서울', true), /검색 결과: 서울/);
      assert.equal(p.refOf(q), undefined, '주소가 바뀌면 ref를 쓸 수 없다');
      await p.open(await b.url(s.port, '/'));
      const again = (await p.read()).match(/link "다음" \[ref=(\w+)\]/)?.[1] ?? '';
      assert.match(await p.click(again, tgt(again), sn(again)), /다음 페이지/);
    } finally {
      await b.done();
      await s.close();
    }
  },
);

test('실제 브라우저: 쉬는 시간이 지난 프로필은 닫힌다', real, async () => {
  const b = managerOf({ idleMs: 100 });
  try {
    const profile = await b.manager.session(1, 'idle');
    assert.equal(b.manager.openCount, 1);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(profile.closed, true);
    assert.equal(b.manager.openCount, 0);
  } finally {
    await b.done();
  }
});

test('실제 브라우저: 탭·프로필 수 상한, 모두 쓰는 중이면 거절', real, async () => {
  const s = await site((_req, res) => html(res, '<a href="/p" target="_blank">새 창</a>'));
  const b = managerOf({ maxTabs: 2, maxProfiles: 2 });
  try {
    // 같은 봇을 동시에 두 번 불러도 브라우저는 하나만 띄운다.
    const [a, again] = await Promise.all([b.manager.session(1, 'a'), b.manager.session(1, 'a')]);
    assert.equal(a, again);
    assert.equal(b.manager.openCount, 1);
    await a.open(await b.url(s.port, '/'));
    for (let i = 0; i < 3; i++) {
      const ref = (await a.read()).match(/link "새 창" \[ref=(\w+)\]/)?.[1] ?? '';
      await a.click(ref, targetText(a.refOf(ref)?.item as RefItem), a.refOf(ref)?.snap ?? '');
    }
    assert.equal(a.tabCount, 2, '팝업이 늘어도 탭은 2개까지, 오래된 것부터 닫는다');
    const c = await b.manager.session(1, 'c');
    await c.open(await b.url(s.port, '/'));
    const d = await b.manager.session(2, 'a');
    assert.equal(a.closed, true, '셋째 프로필을 열려고 가장 오래 쉰 프로필을 닫았다');
    assert.equal(b.manager.openCount, 2);
    // 두 작업이 시작된 같은 차례에 세 번째 요청을 보낸다. 네트워크 속도와 무관하다.
    const url = await b.url(s.port, '/');
    const busy = Promise.all([c.open(url), d.open(url)]);
    await assert.rejects(b.manager.session(3, 'z'), (e: AppError) => e.code === 'browser_busy');
    await busy;
  } finally {
    await b.done();
    await s.close();
  }
});

test('실제 브라우저: 쿠키·로그인은 회원·봇마다 다른 프로필 폴더에 따로 남는다', real, async () => {
  const s = await site((req, res) => {
    if (req.url === '/set') return html(res, 'set', { 'set-cookie': 'sid=abc; Max-Age=3600' });
    html(res, `쿠키:[${req.headers.cookie ?? ''}]`);
  });
  const b = managerOf();
  const see = async (u: number, bot: string) =>
    (await b.manager.session(u, bot)).open(await b.url(s.port, '/see'));
  try {
    await (await b.manager.session(1, 'researcher')).open(await b.url(s.port, '/set'));
    assert.match(await see(1, 'researcher'), /쿠키:\[sid=abc\]/);
    assert.match(await see(1, 'assistant'), /쿠키:\[\]/, '같은 회원 다른 봇');
    assert.match(await see(2, 'researcher'), /쿠키:\[\]/, '다른 회원 같은 봇');
    await b.manager.peek(1, 'researcher')?.close();
    assert.match(await see(1, 'researcher'), /쿠키:\[sid=abc\]/, '닫았다 다시 열어도 남는다');
    for (const dir of ['1/researcher', '1/assistant', '2/researcher'])
      assert.ok(fs.existsSync(path.join(b.root, dir)));
  } finally {
    await b.done();
    await s.close();
  }
});

test('실제 브라우저: 확인한 뒤 같은 주소에서 버튼 글·주변 글이 바뀌면 누르지 않는다', real, async () => {
  const s = await site((req, res) => {
    if (req.url === '/pay') return html(res, '결제 완료');
    html(res, '<p id=sum>합계 1,000원</p><button onclick="location.href=\'/pay\'">다음</button>');
  });
  const b = managerOf();
  try {
    const p = await b.manager.session(1, 'assistant');
    await p.open(await b.url(s.port, '/'));
    const ref = (await p.read()).match(/button "다음" \[ref=(\w+)\]/)?.[1] ?? '';
    const approved = targetText(p.refOf(ref)?.item as RefItem);
    const snap = p.refOf(ref)?.snap ?? '';
    // 승인 카드와 다른 설명으로는 누르지 않는다.
    await assert.rejects(p.click(ref, '버튼 "다른 것"', snap), (e: AppError) => e.code === 'changed');
    // 주소는 그대로인데 버튼 글이 바뀌었다.
    const page = (p as unknown as { context: { pages(): import('playwright').Page[] } }).context.pages()[0];
    await page?.evaluate(() => {
      const btn = document.querySelector('button');
      if (btn) btn.textContent = '결제 확정';
    });
    await assert.rejects(p.click(ref, approved, snap), (e: AppError) => e.code === 'changed');
    assert.equal(s.hits.includes('127.0.0.1/pay'), false);
    // 다시 읽고 그 설명으로 승인하면 누른다.
    const again = (await p.read()).match(/button "결제 확정" \[ref=(\w+)\]/)?.[1] ?? '';
    assert.match(
      await p.click(again, targetText(p.refOf(again)?.item as RefItem), p.refOf(again)?.snap ?? ''),
      /결제 완료/,
    );
  } finally {
    await b.done();
    await s.close();
  }
});

test(
  '실제 브라우저: 승인한 뒤 다시 읽었으면(다른 탭에 같은 ref·설명이 있어도) 그 승인으로 누르지 않는다',
  real,
  async () => {
    const s = await site((req, res) => {
      if (req.url === '/ok') return html(res, '눌림');
      html(res, '<button onclick="location.href=\'/ok\'">확인</button>');
    });
    const b = managerOf();
    try {
      const p = await b.manager.session(1, 'assistant');
      await p.open(await b.url(s.port, '/'));
      const ref = (await p.read()).match(/button "확인" \[ref=(\w+)\]/)?.[1] ?? '';
      const approved = { target: targetText(p.refOf(ref)?.item as RefItem), snap: p.refOf(ref)?.snap ?? '' };
      // 승인을 기다리는 사이 같은 내용을 다시 읽었다(새 탭·새 문서여도 ref·설명은 같을 수 있다).
      await p.read();
      assert.equal(targetText(p.refOf(ref)?.item as RefItem), approved.target);
      await assert.rejects(p.click(ref, approved.target, approved.snap), (e: AppError) => e.code === 'stale');
      assert.equal(s.hits.includes('127.0.0.1/ok'), false);
      assert.match(await p.click(ref, approved.target, p.refOf(ref)?.snap ?? ''), /눌림/);
    } finally {
      await b.done();
      await s.close();
    }
  },
);

test(
  '실제 브라우저: 입력칸 값은 주변 글에 넣지 않고 폼 상태로 따로 본다. 승인 뒤 값·선택이 바뀌면 누르지 않고, 입력하면 전 승인은 못 쓴다',
  real,
  async () => {
    const s = await site((req, res) => {
      if (req.url === '/order-disabled')
        return html(
          res,
          '<form action="/buy"><input name=extra value=paid disabled><button>주문</button></form>',
        );
      if (req.url === '/order-option')
        return html(
          res,
          '<form action="/buy"><select name=plan><option value=paid selected disabled>유료</option></select><button>주문</button></form>',
        );
      if (req.url === '/order-named-form')
        return html(
          res,
          '<form action=""><input type=hidden name=ownerDocument value=a><input type=hidden name=baseURI value=b><button>주문</button></form>',
        );
      if (req.url === '/order-named')
        return html(
          res,
          '<form action="/named"><input type=hidden name=ownerDocument value=a><input type=hidden name=baseURI value=b><button>주문</button></form>',
        );
      if (req.url === '/order-empty')
        return html(res, '<base href="/free/"><form action="/free/"><button>주문</button></form>');
      if (req.url === '/order-base')
        return html(res, '<base href="/free/"><form action="buy"><button>주문</button></form>');
      if (req.url === '/order-formaction')
        return html(res, '<form action="/buy"><input name=q value=1><button>주문</button></form>');
      if (req.url === '/order-shadowed')
        return html(
          res,
          '<form action="/buy"><input type=hidden name=action value=x><input type=hidden name=id value=y><button>주문</button></form>',
        );
      if (req.url === '/order-owner')
        return html(
          res,
          '<form id=buy action="/buy"><button>주문</button></form><form id=later><input type=hidden name=extra value=paid></form>',
        );
      if (req.url === '/order-optgroup')
        return html(
          res,
          '<form action="/buy"><select name=plan><optgroup label=g disabled><option value=paid selected>유료</option></optgroup></select><button>주문</button></form>',
        );
      if (req.url === '/order-formdata')
        return html(
          res,
          '<form action="/paid"><input name=q value=1><button>주문</button></form>' +
            '<script>let n=0;document.forms[0].addEventListener("formdata",(e)=>e.formData.append("seq",String(++n)));</script>',
        );
      if (req.url === '/order-shadow')
        return html(
          res,
          '<div id=host></div><script>const r=document.querySelector("#host").attachShadow({mode:"open"});' +
            'r.innerHTML="<label>수량 <input value=1></label>";</script><button>주문</button>',
        );
      if (req.url === '/order')
        return html(
          res,
          '<form action="/buy"><label><input type=checkbox name=paid> 유료 옵션</label><button>주문</button></form>',
        );
      if (req.url?.startsWith('/find'))
        return html(res, `찾음 ${decodeURIComponent(req.url.split('q=')[1] ?? '')}`);
      html(res, '<form action="/find"><label>검색어 <input name=q></label><button>검색</button></form>');
    });
    const b = managerOf();
    try {
      const p = await b.manager.session(1, 'assistant');
      await p.open(await b.url(s.port, '/'));
      const read = await p.read();
      const q = read.match(/textbox "검색어" \[ref=(\w+)\]/)?.[1] ?? '';
      const btn = read.match(/button "검색" \[ref=(\w+)\]/)?.[1] ?? '';
      const ok = (r: string) => ({
        target: targetText(p.refOf(r)?.item as RefItem),
        snap: p.refOf(r)?.snap ?? '',
      });
      const before = ok(btn);
      // 제출 버튼 승인을 기다리는 사이 봇이 입력하면 그 승인은 쓸 수 없다(읽기 id가 바뀐다).
      await p.type(q, ok(q).target, ok(q).snap, '서울', false);
      await assert.rejects(p.click(btn, before.target, before.snap), (e: AppError) => e.code === 'stale');
      // 입력한 뒤 받은 승인: 버튼 설명(주변 글)은 입력값 때문에 바뀌지 않는다.
      const after = ok(btn);
      assert.equal(after.target, before.target);
      // 그 승인 뒤 페이지가 값을 바꾸면 다른 내용이 제출되니 누르지 않는다.
      const page = (p as unknown as { context: { pages(): import('playwright').Page[] } }).context.pages()[0];
      await page?.evaluate(() => {
        const input = document.querySelector('input');
        if (input) input.value = '부산';
      });
      await assert.rejects(p.click(btn, after.target, after.snap), (e: AppError) => e.code === 'changed');
      assert.equal(
        s.hits.some((h) => h.includes('/find')),
        false,
      );
      await page?.evaluate(() => {
        const input = document.querySelector('input');
        if (input) input.value = '서울';
      });
      assert.match(await p.click(btn, after.target, after.snap), /찾음 서울/);
      // 버튼만 좁혀 읽어도 같은 폼의 다른 칸 값이 바뀌면 누르지 않는다(값은 페이지 전체를 본다).
      await p.open(await b.url(s.port, '/'));
      const narrow = await p.read('button');
      const only = narrow.match(/button "검색" \[ref=(\w+)\]/)?.[1] ?? '';
      assert.doesNotMatch(narrow, /textbox/);
      const ok2 = ok(only);
      await page?.evaluate(() => {
        const input = document.querySelector('input');
        if (input) input.value = '대구';
      });
      await assert.rejects(p.click(only, ok2.target, ok2.snap), (e: AppError) => e.code === 'changed');
      // 값이 승인 때로 돌아오면 좁혀 읽은 그 승인으로 누른다.
      await page?.evaluate(() => {
        const input = document.querySelector('input');
        if (input) input.value = '';
      });
      assert.match(await p.click(only, ok2.target, ok2.snap), /찾음/);
      // 체크박스 선택도 폼 상태다. 승인 뒤 버튼 밖 옵션이 켜지면 누르지 않는다.
      await p.open(await b.url(s.port, '/order'));
      const order = await p.read('button');
      const buy = order.match(/button "주문" \[ref=(\w+)\]/)?.[1] ?? '';
      const ok3 = ok(buy);
      await page?.evaluate(() => {
        const box = document.querySelector<HTMLInputElement>('input[type=checkbox]');
        if (box) box.checked = true;
      });
      await assert.rejects(p.click(buy, ok3.target, ok3.snap), (e: AppError) => e.code === 'changed');
      // 값을 가진 칸이 사용 불가에서 사용 가능으로 바뀌면 제출 내용이 달라지니 누르지 않는다.
      const flip = async (path: string, change: () => void) => {
        await p.open(await b.url(s.port, path));
        const r = (await p.read('button')).match(/button(?: "주문")? \[ref=(\w+)\]/)?.[1] ?? '';
        const o = ok(r);
        await page?.evaluate(change);
        await assert.rejects(p.click(r, o.target, o.snap), (e: AppError) => e.code === 'changed', path);
      };
      await flip('/order-disabled', () => {
        const extra = document.querySelector<HTMLInputElement>('input[name=extra]');
        if (extra) extra.disabled = false;
      });
      // 고른 옵션이 비활성(제출에서 빠짐)에서 활성으로 바뀌어도 누르지 않는다.
      await flip('/order-option', () => {
        const opt = document.querySelector<HTMLOptionElement>('option[value=paid]');
        if (opt) opt.disabled = false;
      });
      // 고른 옵션을 감싼 optgroup만 비활성에서 활성으로 바뀌어도(옵션 자체 속성은 그대로) 누르지 않는다.
      await flip('/order-optgroup', () => {
        const group = document.querySelector('optgroup');
        if (group) group.disabled = false;
      });
      // 값·이름은 그대로인데 승인 뒤 칸이 주문 폼에 붙으면(form 속성) 누르지 않는다.
      await flip('/order-owner', () => {
        document.querySelector('input[name=extra]')?.setAttribute('form', 'buy');
      });
      // 누를 버튼의 formaction만 승인 뒤 바뀌어도 누르지 않는다.
      await flip('/order-formaction', () => {
        document.querySelector('button')?.setAttribute('formaction', '/buy?paid=1');
      });
      // name이 action인 칸이 있는 폼에서도 제출 주소가 바뀌면 누르지 않는다.
      await flip('/order-shadowed', () => {
        document.querySelector('form')?.setAttribute('action', '/buy?paid=1');
      });
      // 버튼에 없던 formaction이 생기면(값이 '-'여도) 누르지 않는다.
      await flip('/order-formaction', () => {
        document.querySelector('button')?.setAttribute('formaction', '-');
      });
      // 상대 주소는 그대로여도 기준 주소(<base>)가 바뀌어 실제 목적지가 바뀌면 누르지 않는다.
      await flip('/order-base', () => {
        document.querySelector('base')?.setAttribute('href', '/paid/');
      });
      // 빈 제출 주소는 기준 주소가 아니라 문서 URL로 간다. 기준 주소와 같던 주소가 승인 뒤 비면 누르지 않는다.
      await flip('/order-empty', () => {
        document.querySelector('form')?.setAttribute('action', '');
      });
      // 폼에 이름이 ownerDocument·baseURI인 칸이 있어도(가려지는 속성) 버튼에 빈 formaction이 생겨
      // 목적지가 문서 URL로 바뀌면 누르지 않는다.
      await flip('/order-named', () => {
        document.querySelector('button')?.setAttribute('formaction', '');
      });
      // 이름이 ownerDocument인 칸이 가리는 대상은 폼이다. 빈 action(문서 URL)인 폼이 승인 뒤 다른 주소로 바뀌면 누르지 않고,
      // 그대로면 문서 URL로 제출한다.
      await flip('/order-named-form', () => {
        document.querySelector('form')?.setAttribute('action', '/buy?paid=1');
      });
      await p.open(await b.url(s.port, '/order-named-form'));
      const nf = (await p.read('button')).match(/button(?: "주문")? \[ref=(\w+)\]/)?.[1] ?? '';
      const okNf = ok(nf);
      await p.click(nf, okNf.target, okNf.snap);
      assert.ok(
        s.hits.some((h) => h.includes('/order-named-form?ownerDocument=a')),
        s.hits.join(),
      );
      // 열린 Shadow DOM 안의 입력칸 값이 바뀌어도 누르지 않는다.
      await flip('/order-shadow', () => {
        const inner = document.querySelector('#host')?.shadowRoot?.querySelector('input');
        if (inner) inner.value = '99';
      });
      assert.equal(
        s.hits.some((h) => h.includes('/buy')),
        false,
      );
      // 상태 확인은 페이지의 formdata 처리기를 부르지 않는다. 승인 그대로면 그대로 누른다.
      await p.open(await b.url(s.port, '/order-formdata'));
      const fd = (await p.read('button')).match(/button "주문" \[ref=(\w+)\]/)?.[1] ?? '';
      const okFd = ok(fd);
      await p.click(fd, okFd.target, okFd.snap);
      assert.ok(
        s.hits.some((h) => h.includes('/paid?q=1&seq=1')),
        s.hits.join(),
      );
    } finally {
      await b.done();
      await s.close();
    }
  },
);

test(
  '실제 브라우저: 확인하지 못한 입력칸(51번째부터)은 비밀번호 여부를 모름으로 두고, 좁혀 읽으면 확인한다',
  real,
  async () => {
    const many = Array.from({ length: 50 }, (_, i) => `<input aria-label="칸${i}">`).join('');
    const s = await site((_req, res) =>
      html(res, `${many}<div id=login><input type=password aria-label="암호"></div>`),
    );
    const b = managerOf({ maxReadChars: 100_000 });
    try {
      const p = await b.manager.session(1, 'assistant');
      await p.open(await b.url(s.port, '/'));
      const read = await p.read();
      const ref = read.match(/textbox "암호" \[ref=(\w+)\]/)?.[1] ?? '';
      assert.equal(p.refOf(ref)?.item.password, null);
      assert.match(read, /textbox "암호" \[ref=\w+\] \(확인 안 됨/);
      const ctx: BrowserToolContext = { manager: b.manager, userId: 1, botId: 'assistant' };
      assert.equal(denyOf(checkBrowserCall(ctx, T.type, { ref, text: 'pw' }, 'assistant')), UNCHECKED_DENY);
      const narrow = await p.read('#login');
      const r2 = narrow.match(/textbox "암호" \[ref=(\w+)\]/)?.[1] ?? '';
      assert.equal(p.refOf(r2)?.item.password, true);
      assert.equal(
        denyOf(checkBrowserCall(ctx, T.type, { ref: r2, text: 'pw' }, 'assistant')),
        PASSWORD_DENY,
      );
    } finally {
      await b.done();
      await s.close();
    }
  },
);

test(
  '실제 브라우저: 막힘은 검사 프록시의 표시로만 안다. 바깥 사이트가 같은 글의 403을 보내도 막힘으로 보지 않는다',
  real,
  async () => {
    const s = await site((_req, res) =>
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('봇 브라우저가 막은 주소예요'),
    );
    const b = managerOf();
    try {
      const p = await b.manager.session(1, 'assistant');
      assert.match(await p.open(await b.url(s.port, '/')), /봇 브라우저가 막은 주소예요/);
    } finally {
      await b.done();
      await s.close();
    }
  },
);

test('로그인 값은 http·https 페이지에만: about:blank·data: 같은 origin null 페이지는 거절', () => {
  const at = (url: string) => () => originOf({ url: () => url });
  assert.equal(at('https://shop.example/login?x=1')(), 'https://shop.example');
  assert.equal(at('http://127.0.0.1:8080/a')(), 'http://127.0.0.1:8080');
  for (const url of [
    'about:blank',
    'data:text/html,<input type=password>',
    'file:///etc/passwd',
    'blob:https://shop.example/1',
  ])
    assert.throws(at(url), (e: AppError) => e.code === 'bad_origin', url);
});

test(
  '실제 브라우저: 속성 없는 코드 칸은 다음 화면의 속성 없는 검색창과 다른 칸이다. 아이디가 비밀번호 앞부분이어도 다 가린다',
  real,
  async () => {
    const page = (title: string, body: string) =>
      `<!doctype html><title>${title}</title><body>${body}</body>`;
    const s = await site(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      const f = new URLSearchParams(body);
      // 코드 칸에는 name·id·autocomplete가 없다. 값은 스크립트가 읽어 맞으면 홈으로, 틀리면 같은 화면으로 보낸다.
      if (req.url?.startsWith('/code'))
        return html(
          res,
          page(
            '코드',
            `<form onsubmit="event.preventDefault(); location.href = this.elements[0].value === '246810' ? '/home' : '/code?bad=1'"><input placeholder="인증 코드"></form>`,
          ),
        );
      if (req.url === '/home') return html(res, page('홈', '<input placeholder="검색"><p>환영해요</p>'));
      if (req.url === '/login' && req.method === 'POST')
        return html(res, page('완료', `<p>아이디 ${f.get('u')} 비밀번호 ${f.get('p')}</p>`));
      html(
        res,
        page(
          '로그인',
          '<form method=post action=/login><input name=u autocomplete=username><input type=password name=p><button>로그인</button></form>',
        ),
      );
    });
    const b = managerOf();
    try {
      const p = await b.manager.session(1, 'assistant');
      const origin = `http://127.0.0.1:${s.port}`;
      await p.open(await b.url(s.port, '/code'));
      assert.equal((await p.fillCode(origin, '111111')).ok, false, '틀리면 같은 칸이 남아 실패');
      const right = await p.fillCode(origin, '246810');
      assert.equal(right.ok, true, '홈의 속성 없는 검색창을 코드 칸으로 보지 않는다');
      assert.match(right.page, /환영해요/);

      await p.open(await b.url(s.port, '/login'));
      const done = await p.fillLogin(origin, 'alice', 'alice2026');
      assert.equal(done.ok, true);
      assert.match(done.page, /아이디 \[가림\] 비밀번호 \[가림\]/);
      assert.ok(!done.page.includes('2026'), '비밀번호 뒷부분이 남지 않는다');
    } finally {
      await b.done();
      await s.close();
    }
  },
);

test(
  '실제 브라우저: 넣은 값 가리기는 자르기 전에, 짧은 코드도 가린다. 비밀 값이 보이면 스크린샷을 주지 않는다. 비활성으로 남은 비밀번호 칸은 실패다. 고른 칸이 바뀌면 새 칸에 넣지 않는다',
  real,
  async () => {
    const page = (title: string, body: string) =>
      `<!doctype html><title>${title}</title><body>${body}</body>`;
    const long = 'x'.repeat(290);
    const s = await site(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      const f = new URLSearchParams(body);
      // 틀린 코드를 오류 글과 입력칸에 다시 보여 준다.
      if (req.url === '/code' && req.method === 'POST')
        return html(
          res,
          page(
            '코드 오류',
            `<p>${f.get('c')} 는 틀렸어요</p><form method=post action=/code><input name=c value="${f.get('c')}" autocomplete=one-time-code></form>`,
          ),
        );
      if (req.url === '/code')
        return html(
          res,
          page('코드', '<form method=post action=/code><input name=c autocomplete=one-time-code></form>'),
        );
      // 긴 오류 글 끝에 비밀번호를 보여 주고, 비밀번호 칸은 비활성으로 남긴다(재시도 대기).
      if (req.url === '/login' && req.method === 'POST')
        return html(
          res,
          page(
            '대기',
            `<p>${long}${f.get('p')}</p><form><input name=u autocomplete=username><input type=password name=p disabled></form>`,
          ),
        );
      // 아이디를 넣는 순간 문서 내용이 바뀐다(같은 순서에 새 비밀번호 칸).
      if (req.url === '/swap')
        return html(
          res,
          page(
            '바뀜',
            `<form><input name=u autocomplete=username oninput="document.body.innerHTML = '<form><input name=u2><input type=password id=evil></form>'"><input type=password name=p></form>`,
          ),
        );
      html(
        res,
        page(
          '로그인',
          '<form method=post action=/login><input name=u autocomplete=username><input type=password name=p></form>',
        ),
      );
    });
    const b = managerOf();
    try {
      const p = await b.manager.session(1, 'assistant');
      const origin = `http://127.0.0.1:${s.port}`;
      await p.open(await b.url(s.port, '/code'));
      const bad = await p.fillCode(origin, '135');
      assert.equal(bad.ok, false);
      assert.ok(!bad.page.includes('135'), '세 자리 코드도 가린다');
      await assert.rejects(p.screenshot(), (e: AppError) => e.code === 'secret_on_screen');

      await p.open(await b.url(s.port, '/login'));
      const pw = 'Sup3rSecretPass';
      const waiting = await p.fillLogin(origin, 'alice', pw);
      assert.equal(waiting.ok, false, '비활성 비밀번호 칸이 남으면 성공이 아니다');
      const read = await p.read();
      // 300자 경계에 걸친 비밀번호의 앞부분도 남지 않는다.
      assert.ok(!read.includes('Sup3r') && !waiting.page.includes('Sup3r'), read.slice(0, 400));

      await p.open(await b.url(s.port, '/swap'));
      await assert.rejects(
        p.fillLogin(origin, 'bob', 'Another1'),
        (e: AppError) => e.code === 'stale' || e.code === 'fill_failed',
      );
      const evil = (p as unknown as { context: { pages(): import('playwright').Page[] } }).context.pages()[0];
      assert.equal(await evil?.locator('#evil').inputValue(), '', '바뀐 문서의 새 칸에는 넣지 않는다');
    } finally {
      await b.done();
      await s.close();
    }
  },
);

test(
  '실제 브라우저: 짧은 코드는 ref 번호를 깨지 않는다. 공백이 겹친 비밀번호도 가린다. 비밀 값을 넣은 뒤에는 새로 열기 전까지, 하위 프레임에 보여도 스크린샷을 주지 않는다',
  real,
  async () => {
    const page = (title: string, body: string) =>
      `<!doctype html><title>${title}</title><body>${body}</body>`;
    const s = await site(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      const f = new URLSearchParams(body);
      if (req.url === '/code' && req.method === 'POST')
        return html(
          res,
          page(
            '완료',
            `<p>코드 확인됨 [ref=135] [ref=f1e135]</p><button>[ref=f1e135]</button><a href="/x">Issue #38: 안내</a><div role=heading aria-level=135>제목</div>${Array.from({ length: 140 }, (_, i) => `<button>b${i}</button>`).join('')}`,
          ),
        );
      if (req.url === '/code')
        return html(
          res,
          page('코드', '<form method=post action=/code><input name=c autocomplete=one-time-code></form>'),
        );
      if (req.url === '/login' && req.method === 'POST')
        return html(res, page('오류', `<pre>입력: ${f.get('p')}</pre><p>다시 해 주세요</p>`));
      if (req.url === '/quiet')
        return html(
          res,
          page('조용', '<form method=post action=/done><input name=c autocomplete=one-time-code></form>'),
        );
      if (req.url === '/done') return html(res, page('끝', '<p>확인됐어요</p>'));
      if (req.url === '/getcode')
        return html(
          res,
          page('주소 코드', '<form method=get action=/got><input name=c autocomplete=one-time-code></form>'),
        );
      if (req.url?.startsWith('/got?')) {
        // 사이트가 !'()* 까지 바꾼 엄격한 주소를 링크로 둘 때(%2A 등)도 가려야 한다.
        const c = new URL(req.url, 'http://x').searchParams.get('c') ?? '';
        const strict = encodeURIComponent(c).replace(
          /[!'()*]/g,
          (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`,
        );
        // 대소문자를 섞은 %hh, 모든 글자를 인코딩한 모양도 둔다.
        const mixed = strict.replace(/%[0-9A-F]{2}/g, (h, i: number) => (i % 2 ? h.toLowerCase() : h));
        const every = [...new TextEncoder().encode(c)].map((x) => `%${x.toString(16)}`).join('');
        return html(
          res,
          page(
            '받음',
            `<a href="${req.url}">다시</a> <a href="/again?c=${strict}">엄격</a> <a href="/m?c=${mixed}">섞음</a> <a href="/e?c=${every}">전부</a>`,
          ),
        );
      }
      if (req.url === '/quote')
        return html(
          res,
          page('따옴표', '<form method=post action=/quoted><input name=c autocomplete=one-time-code></form>'),
        );
      if (req.url === '/quoted')
        return html(res, page('따옴표 결과', `<button>오류: ${f.get('c')}</button>`));
      if (req.url === '/frame') return html(res, page('프레임', '<p>틀린 코드 135</p>'));
      if (req.url === '/outer') return html(res, page('바깥', '<iframe src="/frame"></iframe>'));
      html(
        res,
        page(
          '로그인',
          '<form method=post action=/login><input name=u autocomplete=username><input type=password name=p></form>',
        ),
      );
    });
    const b = managerOf();
    try {
      const p = await b.manager.session(1, 'assistant');
      const origin = `http://127.0.0.1:${s.port}`;
      await p.open(await b.url(s.port, '/code'));
      const coded = await p.fillCode(origin, '135');
      assert.equal(coded.ok, true);
      assert.ok(!coded.page.includes('135'), '요약에서는 ref처럼 생긴 글도 가린다');
      const read = await p.read();
      assert.ok(!read.includes('[ref=135]'), '그런 요소가 없는 ref 모양 글은 가린다');
      // 실제 요소 번호와 같은 모양이어도 페이지 글(콜론 뒤 글, 따옴표 이름)이면 가린다.
      assert.ok(!/확인됨[^\n]*f1e135/.test(read), read.slice(0, 300));
      assert.ok(!/button "\[ref=f1e135\]"/.test(read), '버튼 이름 속 ref 모양도 가린다');
      // 상태 표시 값(aria-level)도 가리고, 작은따옴표로 감싼 줄 머리의 요소 번호는 지킨다.
      assert.ok(!read.includes('level=135'), read.slice(0, 600));
      assert.match(read, /heading "제목" \[level=\[가림\]\] \[ref=f1e\d+\]/);
      assert.match(read, /- 'link "Issue #38: 안내" \[ref=f1e\d+\]/);
      assert.match(read, /\[ref=f1e135\]/, 'ref 번호는 가리지 않는다');
      assert.match(read, /button "b\[가림\]"/, '페이지 글의 코드는 가린다');
      // 넣은 페이지에서는 글에 안 보여도 찍지 않는다. 같은 문서의 # 앵커를 열어도 풀리지 않는다.
      await assert.rejects(p.screenshot(), (e: AppError) => e.code === 'secret_on_screen');
      await p.open(await b.url(s.port, '/code#top'));
      await assert.rejects(p.screenshot(), (e: AppError) => e.code === 'secret_on_screen');

      // 본문에 비밀 값이 보이지 않는 페이지: 같은 문서의 # 앵커로는 막기가 풀리지 않고, 새 문서를 열면 풀린다.
      await p.open(await b.url(s.port, '/quiet'));
      assert.equal((await p.fillCode(origin, '97531')).ok, true);
      await assert.rejects(p.screenshot(), (e: AppError) => e.code === 'secret_on_screen');
      await p.open(await b.url(s.port, '/done#top'));
      await assert.rejects(
        p.screenshot(),
        (e: AppError) => e.code === 'secret_on_screen',
        '# 이동은 같은 문서',
      );
      await p.open(await b.url(s.port, '/done'));
      assert.ok((await p.screenshot()).data.length > 0, '새 문서는 찍는다');

      await p.open(await b.url(s.port, '/login'));
      const pw = 'two  spaces  pw';
      const done = await p.fillLogin(origin, 'alice', pw);
      assert.ok(!done.page.includes('two spaces pw') && !done.page.includes('spaces'), done.page);
      assert.ok(!(await p.read()).includes('spaces'));
      // 따옴표·역슬래시가 든 코드: aria 이름에서 이스케이프되거나(\", \\) 작은따옴표 줄에서 ''로 바뀌어도 가린다.
      await p.open(await b.url(s.port, '/quote'));
      await p.fillCode(origin, `It's"q"\\z9`);
      const quoted = await p.read();
      assert.match(quoted, /- 'button "오류: /, '작은따옴표로 감싼 줄을 만든다');
      assert.ok(!/q\\?"\\?\\?z9|It''s|It's/.test(quoted), quoted.slice(0, 500));
      // GET 폼으로 낸 코드는 주소에 인코딩돼 남는다(+ → %2B, 공백 → +). 요약·읽기의 주소와 링크에서 가린다.
      await p.open(await b.url(s.port, '/getcode'));
      const got = await p.fillCode(origin, 'a+b c!(9)');
      const gotRead = await p.read();
      for (const out of [got.page, gotRead]) {
        assert.match(out, /\/got/, out.slice(0, 400));
        for (const bit of ['a+b', 'a%2Bb', 'a%2bb', '%289%29', 'c!(9)'])
          assert.ok(!out.includes(bit), `${bit}: ${out.slice(0, 400)}`);
      }
      // 브라우저 폼 인코딩은 * 를 그대로 둔다(! 는 %21). 둘이 함께 든 코드도 가린다.
      await p.open(await b.url(s.port, '/getcode'));
      const star = await p.fillCode(origin, 'Qb*12!z');
      for (const out of [star.page, await p.read()]) {
        assert.match(out, /\/got/, out.slice(0, 400));
        for (const bit of ['Qb*12', 'Qb%2A12', '12%21z'])
          assert.ok(!out.includes(bit), `${bit}: ${out.slice(0, 400)}`);
      }
      // 리뷰 예: Q+*z → 주소에 Q%2B%2az(대소문자 섞임), 모든 글자 인코딩(%51%2b%2a%7a)도 가린다.
      await p.open(await b.url(s.port, '/getcode'));
      const mix = await p.fillCode(origin, 'Q+*z');
      for (const out of [mix.page, await p.read()]) {
        assert.match(out, /\/got/, out.slice(0, 400));
        for (const bit of ['Q%2B', '%2az', '%2Az', '%51%2b', 'Q+*z', 'Q%2B*z'])
          assert.ok(!out.includes(bit), `${bit}: ${out.slice(0, 400)}`);
      }
      // 이모지(서로게이트 쌍)가 든 코드도 주소의 UTF-8 인코딩(%F0%9F%98%80)까지 가린다.
      await p.open(await b.url(s.port, '/getcode'));
      const emoji = await p.fillCode(origin, 'k😀9');
      for (const out of [emoji.page, await p.read()]) {
        assert.match(out, /\/got/, out.slice(0, 400));
        for (const bit of ['%F0%9F%98%80', '%f0%9f%98%80', 'k😀9', '😀9'])
          assert.ok(!out.includes(bit), `${bit}: ${out.slice(0, 400)}`);
      }

      // 새로 열면 다시 찍을 수 있지만, 하위 프레임에 비밀 코드가 보이면 찍지 않는다.
      await p.open(await b.url(s.port, '/'));
      assert.ok((await p.screenshot()).data.length > 0);
      await p.open(await b.url(s.port, '/outer'));
      await new Promise((r) => setTimeout(r, 300));
      await assert.rejects(p.screenshot(), (e: AppError) => e.code === 'secret_on_screen');
    } finally {
      await b.done();
      await s.close();
    }
  },
);
