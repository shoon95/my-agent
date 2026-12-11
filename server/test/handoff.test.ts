import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { type BrowserContext, chromium } from 'playwright';
import { createApp } from '../src/compose.ts';
import type { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { BROWSER_TOOLS as T } from '../src/modules/bots/permissions.ts';
import {
  HANDOFF_IDLE_MS,
  HANDOFF_MAX_HOLD_MS,
  HANDOFF_WAIT_MS,
  type Handoff,
  type HandoffBrowser,
  HandoffService,
  parseInput,
} from '../src/modules/browser/handoff.ts';
import {
  BrowserManager,
  BrowserProfile,
  DEFAULT_LIMITS,
  HELD_DENY,
  type HumanInput,
  type ScreenFrame,
} from '../src/modules/browser/manager.ts';
import { UrlGuard } from '../src/modules/browser/proxy.ts';
import { latestFrame } from '../src/modules/browser/routes.ts';
import { browserTools, checkBrowserCall } from '../src/modules/browser/tools.ts';
import { FakeRunner } from './fake-runner.ts';

/** 넘겨받기용 가짜 브라우저 */
function fakeBrowser() {
  const b = {
    closed: false,
    heldBy: undefined as number | undefined,
    inputs: [] as HumanInput[],
    stops: 0,
    frame: (_f: ScreenFrame) => {},
    hold: (id: number) => Object.assign(b, { heldBy: id }),
    release: () => Object.assign(b, { heldBy: undefined }),
    humanInput: async (i: HumanInput) => void b.inputs.push(i),
    screencast: async (on: (f: ScreenFrame) => void) => {
      b.frame = on;
      return async () => void Object.assign(b, { stops: b.stops + 1 });
    },
  };
  return b;
}
function service() {
  const clock = { now: 1_000_000 };
  const events: Handoff[] = [];
  const svc = new HandoffService({ now: () => clock.now, notify: (e) => events.push(e.handoff) });
  const ask = (browser: object) => {
    const wait = svc.ask({
      ...{ browser: browser as unknown as HandoffBrowser, runId: 1, botId: 'assistant' },
      ...{ reason: '사람 확인', site: 'a.example', title: '확인' },
    });
    return { wait, id: (events.at(-1) as Handoff).id };
  };
  return { clock, events, svc, ask };
}
const code = (c: string) => (e: AppError) => e.code === c;

test('상태: 요청 → 잡음 → 돌려줌·거절·1분 무입력·안 잡음 만료·조작 시간 상한·브라우저 닫힘. 입력마다 무입력 시간을 다시 잰다', async () => {
  const { clock, events, svc, ask } = service();
  const b = fakeBrowser();
  let { wait, id } = ask(b);
  assert.equal(svc.start(id).status, 'active');
  assert.equal(b.heldBy, id, '잡는 동안 브라우저를 붙잡는다');
  clock.now += HANDOFF_IDLE_MS - 10_000;
  await svc.input(id, { type: 'click', x: 0.5, y: 0.25 });
  clock.now += HANDOFF_IDLE_MS - 10_000;
  svc.sweep();
  assert.equal(svc.get(id)?.status, 'active', '입력이 무입력 시간을 다시 잰다');
  clock.now += 10_000;
  svc.sweep();
  assert.equal((await wait).status, 'idle');
  assert.equal(b.heldBy, undefined, '돌려주면 놓는다');
  assert.deepEqual(b.inputs, [{ type: 'click', x: 0.5, y: 0.25 }]);
  assert.deepEqual(
    events.filter((h) => h.id === id).map((h) => h.status),
    ['pending', 'active', 'idle'],
  );

  ({ wait, id } = ask(b));
  svc.start(id);
  assert.equal(svc.done(id).status, 'returned');
  assert.equal((await wait).status, 'returned');
  assert.throws(() => svc.done(id), code('already_decided'));

  ({ wait, id } = ask(b));
  svc.deny(id);
  assert.equal((await wait).status, 'denied');

  ({ wait, id } = ask(b));
  clock.now += HANDOFF_WAIT_MS;
  svc.sweep();
  assert.deepEqual([(await wait).status, (await wait).startedAt], ['expired', null]);

  ({ wait, id } = ask(b));
  svc.start(id);
  for (let t = 0; t < HANDOFF_MAX_HOLD_MS; t += 30_000) {
    clock.now += 30_000;
    await svc.input(id, { type: 'key', key: 'Tab' }).catch(() => {});
    svc.sweep();
  }
  const held = await wait;
  assert.equal(held.status, 'expired', '계속 입력해도 조작 시간 상한에서 돌려받는다');
  assert.ok(held.startedAt);

  ({ wait, id } = ask(b));
  svc.start(id);
  b.closed = true;
  svc.sweep();
  assert.equal((await wait).status, 'closed');
  assert.equal(b.heldBy, undefined);
});

test('입력 검사: 좌표는 0~1, 키는 허용 목록, 글은 제어 문자 없이 500자까지. 오류 글에 입력이 없다', () => {
  assert.deepEqual(parseInput({ type: 'click', x: 0, y: 1 }), { type: 'click', x: 0, y: 1 });
  assert.deepEqual(parseInput({ type: 'key', key: 'Enter' }), { type: 'key', key: 'Enter' });
  assert.deepEqual(parseInput({ type: 'scroll', dy: -1.5 }), { type: 'scroll', dy: -1.5 });
  const secret = 'typed-Secret-4410';
  assert.deepEqual(parseInput({ type: 'text', text: secret }), { type: 'text', text: secret });
  const bad = [
    { type: 'click', x: 1.2, y: 0.5 },
    { type: 'click', x: 0.5, y: -0.1 },
    { type: 'click', x: '0.5', y: 0.5 },
    { type: 'key', key: 'F5' },
    { type: 'key', key: 'Control+L' },
    { type: 'text', text: `${secret}\n` },
    { type: 'text', text: secret.repeat(40) },
    { type: 'scroll', dy: 0 },
    { type: 'scroll', dy: 9 },
    { type: 'navigate', url: 'http://127.0.0.1' },
    null,
  ];
  for (const body of bad)
    assert.throws(
      () => parseInput(body),
      (e: AppError) => e.code === 'bad_input' && !e.message.includes(secret),
      JSON.stringify(body),
    );
});

test('상한·권한: 브라우저당 열린 요청 1개, 회원당 3개, 잡힌 것은 1개. 다른 회원은 없는 것으로 본다. 잡기 전에는 입력·화면 거절', async () => {
  const { svc, ask } = service();
  const [b1, b2, b3, b4] = [fakeBrowser(), fakeBrowser(), fakeBrowser(), fakeBrowser()];
  const first = ask(b1);
  assert.throws(() => ask(b1), code('handoff_open'));
  const second = ask(b2);
  ask(b3);
  assert.throws(() => ask(b4), code('too_many_handoffs'));
  await assert.rejects(svc.input(first.id, { type: 'key', key: 'Enter' }), code('not_active'));
  await assert.rejects(svc.screen(first.id, { frame: () => {}, end: () => {} }), code('not_active'));
  assert.throws(() => svc.active(first.id), code('not_active'));
  svc.start(first.id);
  assert.throws(() => svc.start(second.id), code('handoff_busy'));
  assert.throws(() => svc.start(first.id), code('already_decided'));

  const other = new HandoffService();
  assert.deepEqual(other.list(), []);
  assert.throws(() => other.start(second.id), code('not_found'));
  assert.throws(() => other.deny(first.id), code('not_found'));
  await assert.rejects(other.input(first.id, { type: 'key', key: 'Enter' }), code('not_found'));

  // 화면: 새로 열면 앞의 것을 멈추고 end(아직 active)를 알린다. 넘겨받기가 끝나면 end를 알리고 멈춘다.
  const frames: ScreenFrame[] = [];
  const ends: Handoff[] = [];
  await svc.screen(first.id, { frame: (f) => frames.push(f), end: (h) => ends.push(h) });
  await svc.screen(first.id, { frame: (f) => frames.push(f), end: (h) => ends.push(h) });
  assert.equal(b1.stops, 1);
  b1.frame({ data: 'AAAA', width: 1280, height: 800 });
  assert.equal(frames.length, 1);
  svc.done(first.id);
  await first.wait;
  assert.deepEqual(
    ends.map((h) => h.status),
    ['active', 'returned'],
  );
  assert.equal(b1.stops, 2);
  assert.throws(
    () => svc.active(first.id),
    code('already_decided'),
    '끝난 넘겨받기의 화면은 already_decided',
  );
});

test('화면: 같은 넘겨받기에 화면 요청이 겹치면 가장 나중 요청만 남는다. 앞의 것은 멈추고 end를 받는다(어느 쪽이 먼저 열려도)', async () => {
  const { svc, ask } = service();
  const b = fakeBrowser();
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const opening: (() => void)[] = [];
    const stopped: number[] = [];
    b.screencast = () =>
      new Promise((resolve) => {
        const k = opening.length + 1;
        opening.push(() => resolve(async () => void stopped.push(k)));
      });
    const { wait, id } = ask(b);
    svc.start(id);
    const ends: [number, string][] = [];
    const open = (k: number) => svc.screen(id, { frame: () => {}, end: (h) => ends.push([k, h.status]) });
    const views = [open(1), open(2)];
    for (let i = 0; i < 10 && opening.length < 2; i++) await new Promise((r) => setImmediate(r));
    assert.equal(opening.length, 2, '두 요청 모두 화면을 열기 시작한다');
    for (const k of order) {
      opening[k]?.();
      await views[k];
    }
    assert.deepEqual(stopped, [1], `${order}: 앞 요청의 화면은 멈춘다`);
    assert.deepEqual(ends, [[1, 'active']], `${order}: 앞 요청의 연결은 end를 받고 닫힌다`);
    svc.done(id);
    await wait;
    assert.deepEqual(stopped, [1, 2], `${order}: 끝나면 남은 화면도 멈춘다`);
    assert.deepEqual(ends, [
      [1, 'active'],
      [2, 'returned'],
    ]);
  }
});

/** BrowserProfile용 가짜 탭·CDP 세션·컨텍스트(실제 Chromium 없이 차례와 가림을 본다) */
function fakePage() {
  const page = Object.assign(new EventEmitter(), {
    body: '',
    /** 포커스된 입력 칸의 값(있으면 페이지 글도 이 값을 보인다) */
    field: undefined as string | undefined,
    /** 있으면 포커스된 칸이 iframe 안에 있고 그 값이다(바깥 문서에서는 칸을 찾지 못한다) */
    frameField: undefined as string | undefined,
    /** 있으면 글 넣기가 이 약속을 기다린다(입력이 도는 사이를 만든다) */
    typeGate: undefined as Promise<void> | undefined,
    keyboard: {
      type: async (t: string) => {
        await page.typeGate;
        page.body += t;
      },
      press: async () => {},
    },
    mouse: { click: async () => {}, wheel: async () => {} },
    evaluate: async (fn?: { name?: string }) =>
      fn?.name === 'focusedValue'
        ? page.frameField === undefined && !page.noFocus
          ? (page.field ?? page.body)
          : null
        : `입력: ${page.frameField ?? page.field ?? page.body}`,
    /** 바깥 문서와 칸이 든 iframe 사이에 둘 빈 프레임 수 */
    emptyFrames: 0,
    /** 답하지 않는(멎은) 프레임 수 */
    hungFrames: 0,
    /** 포커스가 입력 칸 밖에 있다(어느 프레임에도 칸이 없다) */
    noFocus: false,
    frames: () => [
      page,
      ...Array.from({ length: page.emptyFrames }, () => ({ evaluate: async () => null })),
      ...Array.from({ length: page.hungFrames }, () => ({ evaluate: () => new Promise(() => {}) })),
      {
        evaluate: async (fn?: { name?: string }) =>
          fn?.name === 'focusedValue' ? (page.frameField ?? null) : '',
      },
    ],
    title: async () => '확인',
    url: () => 'https://a.example/',
    waitForLoadState: async () => {},
    close: async () => {},
  });
  return page;
}
function fakeContext() {
  const pages = [fakePage()];
  const sessions: { page: unknown; sent: string[]; detached: boolean }[] = [];
  /** gate가 켜져 있으면 새 CDP 세션은 open()을 부를 때까지 만들어지지 않는다. fail이면 세션 만들기가 실패한다. */
  const gate = { on: false, open: [] as (() => void)[], fail: false, failStart: false };
  const context = Object.assign(new EventEmitter(), {
    setDefaultNavigationTimeout: () => {},
    setDefaultTimeout: () => {},
    pages: () => pages,
    close: async () => {},
    newCDPSession: (page: unknown) =>
      new Promise((resolve, reject) => {
        if (gate.fail) return reject(new Error('Target closed'));
        const s = Object.assign(new EventEmitter(), {
          page,
          sent: [] as string[],
          detached: false,
          send: async (m: string) => {
            if (gate.failStart && m === 'Page.startScreencast') throw new Error('Target closed');
            s.sent.push(m);
          },
          detach: async () => void Object.assign(s, { detached: true }),
        });
        sessions.push(s);
        if (gate.on) gate.open.push(() => resolve(s));
        else resolve(s);
      }),
  });
  const profile = new BrowserProfile(context as unknown as BrowserContext, DEFAULT_LIMITS, () => {});
  return { context, pages, sessions, gate, profile };
}
const ticks = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

test('돌려주기 전에 차례를 기다리던 사람 입력은 넣지 않는다: X·K·7·Q를 빠르게 보내고 바로 돌려줘도 봇이 읽는 글에 친 글이 없다', async () => {
  const { profile, pages } = fakeContext();
  const { svc, ask } = service();
  const { wait, id } = ask(profile);
  svc.start(id);
  await svc.input(id, { type: 'text', text: 'X' });
  await svc.input(id, { type: 'text', text: 'K' });
  const late = ['7', 'Q'].map((text) => svc.input(id, { type: 'text', text }));
  svc.done(id);
  const results = await Promise.allSettled(late);
  assert.equal((await wait).status, 'returned');
  const out = await profile.current();
  assert.ok(!out.includes('XK7Q'), `봇이 읽는 글에 사람이 친 글이 있다: ${out}`);
  assert.equal(pages[0]?.body, 'XK', '돌려준 뒤에는 입력을 넣지 않는다');
  for (const r of results)
    assert.ok(
      r.status === 'rejected' && code('already_decided')(r.reason),
      '늦은 입력은 이미 끝난 넘겨받기로 답한다',
    );
  assert.equal(svc.get(id)?.lastInputAt, svc.get(id)?.startedAt, '끝난 뒤 입력 시각을 바꾸지 않는다');
  await profile.close();
});

test('화면: 탭이 바뀌어 새 CDP 세션을 만드는 동안 더 새 탭으로 옮겼거나 멈췄으면 그 세션은 화면을 켜지 않고 떼어 낸다', async () => {
  const { context, pages, sessions, gate, profile } = fakeContext();
  const stop = await profile.screencast(() => {});
  assert.deepEqual(sessions[0]?.sent, ['Page.startScreencast']);
  gate.on = true;
  // 1) 팝업 두 개가 잇달아 열린다. 나중 탭의 세션이 먼저 만들어지고, 앞 탭의 세션은 그 뒤에 온다.
  for (const n of [1, 2]) {
    pages.push(fakePage());
    context.emit('page', pages[n]);
    await ticks();
  }
  assert.equal(gate.open.length, 2);
  gate.open[1]?.();
  await ticks();
  gate.open[0]?.();
  await ticks();
  const [, s2, s3] = sessions;
  assert.deepEqual([s3?.page, s3?.sent, s3?.detached], [pages[2], ['Page.startScreencast'], false]);
  assert.equal(s2?.detached, true, '앞 탭의 늦은 세션은 떼어 낸다');
  assert.ok(!s2?.sent.includes('Page.startScreencast'), '앞 탭의 늦은 세션은 화면을 켜지 않는다');
  // 2) 탭이 또 바뀌어 세션을 만드는 중에 화면을 멈춘다.
  pages.push(fakePage());
  context.emit('page', pages[3]);
  await ticks();
  await stop();
  gate.open[2]?.();
  await ticks();
  const s4 = sessions[3];
  assert.equal(s4?.detached, true, '멈춘 뒤 만들어진 세션은 떼어 낸다');
  assert.ok(!s4?.sent.includes('Page.startScreencast'), '멈춘 뒤 만들어진 세션은 화면을 켜지 않는다');
  await profile.close();
});

test('사람이 조작 중이면 그 봇의 브라우저 도구를 모두 거절한다(다른 봇은 그대로)', () => {
  const manager = {
    peek: (_u: number, bot: string) => ({
      heldBy: bot === 'assistant' ? 7 : undefined,
      refOf: () => undefined,
    }),
  } as unknown as BrowserManager;
  const ctx = { manager, userId: 1, botId: 'assistant' };
  for (const t of [T.read, T.open, T.screenshot, T.handoff])
    assert.deepEqual(checkBrowserCall(ctx, t, {}, 'assistant'), { deny: HELD_DENY });
  assert.deepEqual(checkBrowserCall(ctx, T.read, {}, 'researcher'), { input: { bot: 'researcher' } });
});

// ---- 실제 브라우저(Chromium)로 넘겨받기 → 화면 → 누르기·입력 → 돌려주기 → 봇이 다음 페이지를 읽는다 ----
const hasBrowser = await chromium.launch().then(
  (b) => b.close().then(() => true),
  () => false,
);
const real = { skip: hasBrowser ? false : 'Chromium이 없어서 건너뜀(npx playwright install chromium)' };

/** 캡차 흉내 페이지: 사람 확인 상자(누를 때마다 켜짐·꺼짐)와 글자 따라 쓰기. 위치는 고정(1280×800 화면 기준). */
async function captchaSite() {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.headers.host?.split(':')[0]}${req.url}`);
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (title: string, body: string) =>
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(`<!doctype html><title>${title}</title><body style="margin:0">${body}</body>`);
    if (url.pathname === '/next') {
      const ok = url.searchParams.get('human') === '1' && url.searchParams.get('word') === WORD;
      return html('결과', ok ? `<p>다음 글: 파란 고래 42</p><p>입력: ${WORD}</p>` : '<p>확인 실패</p>');
    }
    const pos = (top: number) => `position:absolute;left:100px;top:${top}px;width:300px;height:100px`;
    html(
      '사람 확인',
      `<div id=box style="${pos(100)};background:#ccc" onclick="const on=human.value!=='1';human.value=on?'1':'';this.style.background=on?'#4a4':'#ccc'">사람입니다</div>
       <form action=/next style="${pos(300)}"><input type=hidden name=human id=human>
       <p>글자를 따라 쓰세요: ${[...WORD].join(' ')}</p><input name=word style="position:absolute;left:0;top:60px;width:300px;height:40px"></form>
       <a href="http://localhost:${port}/secret" style="${pos(600)}">내부 링크</a>`,
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return { port, hits, close: () => new Promise((r) => server.close(r)) };
}
const WORD = 'XK7Q';
/** 1280×800 화면의 점 → 비율 좌표 */
const at = (x: number, y: number) => ({ type: 'click', x: x / 1280, y: y / 800 });

/** 화면 스트림(SSE)을 읽는다. got은 프레임이 도착한 시각(performance.now). */
async function screen(url: string, token: string) {
  const ctrl = new AbortController();
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
  const frames: (ScreenFrame & { got: number })[] = [];
  const ends: { handoff: Handoff }[] = [];
  void (async () => {
    let buf = '';
    const dec = new TextDecoder();
    try {
      for await (const chunk of r.body as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1] ?? '{}';
          if (/^event: frame$/m.test(block)) frames.push({ ...JSON.parse(data), got: performance.now() });
          if (/^event: end$/m.test(block)) ends.push(JSON.parse(data));
        }
      }
    } catch {}
  })();
  /** 마지막 프레임과 다른 새 프레임을 기다린다. */
  const changed = async (n: number) => {
    const before = frames[n - 1]?.data;
    for (let k = 0; k < 300; k++) {
      const f = frames.slice(n).find((x) => x.data !== before);
      if (f) return f;
      await new Promise((res) => setTimeout(res, 5));
    }
    throw new Error('바뀐 화면이 오지 않았다');
  };
  return { status: r.status, frames, ends, changed, close: () => ctrl.abort() };
}

test(
  '실제 브라우저: 넘겨받기 → 화면 프레임 → 누르기·입력 → 돌려주기 → 봇이 다음 페이지를 읽는다. 화면 갱신 1초 이내, 사람 입력은 남지 않는다',
  real,
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-handoff-'));
    const logged: string[] = [];
    const original = { log: console.log, error: console.error, warn: console.warn };
    for (const level of ['log', 'error', 'warn'] as const)
      console[level] = (...args: unknown[]) => logged.push(args.map(String).join(' '));
    const s = await captchaSite();
    const manager = new BrowserManager({
      root: path.join(dir, 'browser'),
      guard: new UrlGuard({ allowPrivateHosts: ['127.0.0.1'] }),
      limits: { idleMs: 1000 },
    });
    const config = { ...loadConfig({ SIGNUP_CODE: 'signup-code-123456' }), dataDir: dir };
    const db = openDb(dir);
    const app = createApp(config, db, new FakeRunner(), { browser: manager });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(app.server.address() as net.AddressInfo).port}`;
    const responses: string[] = [];
    const call = async (method: string, p: string, token: string, body?: unknown) => {
      const r = await fetch(`${base}${p}`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await r.text();
      responses.push(raw);
      return { status: r.status, body: JSON.parse(raw) as Record<string, unknown> };
    };
    const form = { password: 'password-1', signupCode: 'signup-code-123456' };
    const signup = async (email: string) =>
      (await call('POST', '/v1/auth/signup', '', { email, ...form })).body.token as string;
    let view: Awaited<ReturnType<typeof screen>> | undefined;
    try {
      const token = await signup('me@example.invalid');
      const stranger = await signup('other@example.invalid');
      const user = app.accounts.authenticate(`Bearer ${token}`);
      assert.ok(user);
      const scope = app.scope(user);
      const events: { type: string; data: unknown }[] = [];
      scope.events.subscribe(undefined, (e) => events.push(e));
      const ctx = { manager, userId: user.id, botId: 'assistant', handoffs: scope.handoffs, runId: 5 };
      const tools = browserTools(ctx);
      const run = async (name: string, args: Record<string, unknown> = {}) => {
        const t = tools.find((x) => x.name === name);
        const handler = t?.handler as (a: Record<string, unknown>, extra: unknown) => Promise<unknown>;
        const r = (await handler({ ...args, bot: 'assistant' }, {})) as { content: { text: string }[] };
        return r.content.map((c) => c.text).join('\n');
      };
      const pending = async () => {
        for (let i = 0; i < 100; i++) {
          const list = (await call('GET', '/v1/browser/handoffs?status=pending', token)).body
            .handoffs as Handoff[];
          if (list[0]) return list[0];
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('넘겨받기 요청이 오지 않았다');
      };
      const h = `/v1/browser/handoffs`;

      // 1) 봇이 페이지를 열고 넘겨받기를 요청한다. 사람은 HTTP로 잡는다(다른 회원은 못 본다).
      await run('browser_open', { url: `http://127.0.0.1:${s.port}/` });
      const doing = run('browser_handoff', { reason: '사람 확인 상자가 있어요' });
      const req = await pending();
      assert.deepEqual(
        [req.botId, req.runId, req.site, req.title],
        ['assistant', 5, `127.0.0.1:${s.port}`, '사람 확인'],
      );
      assert.equal((await call('POST', `${h}/${req.id}/start`, stranger)).status, 404);
      assert.equal((await call('GET', `${h}/${req.id}/screen`, stranger)).status, 404);
      assert.equal((await call('POST', `${h}/${req.id}/start`, token)).status, 200);
      const p = manager.peek(user.id, 'assistant');
      assert.deepEqual(checkBrowserCall(ctx, T.read, {}, 'assistant'), { deny: HELD_DENY });
      assert.match(await run('browser_read'), /넘겨받아 조작 중/);

      // 2) 화면을 받으며 상자를 누른다. 입력 → 바뀐 프레임 도착까지를 잰다(누를 때마다 색이 바뀐다).
      view = await screen(`${base}${h}/${req.id}/screen`, token);
      assert.equal(view.status, 200);
      await view.changed(0);
      assert.ok(view.frames[0] && view.frames[0].width === 1280 && view.frames[0].height === 800);
      const lat: number[] = [];
      for (let i = 0; i < 11; i++) {
        const n = view.frames.length;
        const t0 = performance.now();
        await call('POST', `${h}/${req.id}/input`, token, at(250, 150));
        lat.push((await view.changed(n)).got - t0);
      }
      const sorted = [...lat].sort((a, b) => a - b);
      t.diagnostic(
        `화면 갱신 지연(ms, ${lat.length}회): 중앙값 ${sorted[5]?.toFixed(0)}, 최대 ${sorted.at(-1)?.toFixed(0)}, ` +
          `프레임 크기 약 ${Math.round((view.frames.at(-1)?.data.length ?? 0) / 1024)}KB(base64)`,
      );
      assert.ok((sorted.at(-1) ?? 0) < 1000, `화면 갱신 1초 이내: ${lat.join(', ')}`);
      await new Promise((r) => setTimeout(r, 1200));
      assert.equal(p?.closed, false, '잡혀 있는 동안 쉬는 시간(1초)이 지나도 닫히지 않는다');

      // 3) 글자 칸을 눌러 입력하고 Enter. 틀린 입력은 400(입력 글은 오류에 없다).
      const bad = await call('POST', `${h}/${req.id}/input`, token, { type: 'key', key: 'F12' });
      assert.equal(bad.status, 400);
      await call('POST', `${h}/${req.id}/input`, token, at(250, 380));
      // 앱이 글자마다 나눠 보내도(1자씩) 이어 친 값 전체로 가린다.
      for (const ch of WORD) await call('POST', `${h}/${req.id}/input`, token, { type: 'text', text: ch });
      const n = view.frames.length;
      await call('POST', `${h}/${req.id}/input`, token, { type: 'key', key: 'Enter' });
      await view.changed(n);
      const done = await call('POST', `${h}/${req.id}/done`, token);
      assert.equal((done.body.handoff as Handoff).status, 'returned');
      for (let i = 0; i < 100 && !view.ends.length; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(view.ends[0]?.handoff.status, 'returned', '화면 스트림은 end를 보내고 닫힌다');
      const late = await call('GET', `${h}/${req.id}/screen`, token);
      assert.deepEqual(
        [late.status, (late.body.error as { code: string }).code],
        [409, 'already_decided'],
        '끝난 넘겨받기의 화면은 입력·돌려주기처럼 already_decided',
      );

      // 4) 봇은 돌려받은 지금 페이지 요약을 받는다(사람이 넣은 글은 가린다). 이어서 읽을 수 있다.
      const out = await doing;
      assert.match(out, /돌려줬어요[\s\S]*다음 글: 파란 고래 42[\s\S]*입력: \[가림\]/);
      for (const form of [WORD, encodeURIComponent(WORD)])
        assert.ok(!out.includes(form), '주소·본문 모두 가린다');
      assert.match(await run('browser_read'), /파란 고래 42/);
      assert.deepEqual(
        events
          .filter((e) => e.type === 'browser_handoff')
          .map((e) => (e.data as { handoff: Handoff }).handoff.status),
        ['pending', 'active', 'returned'],
      );

      // 5) 사람이 눌러도 내부 주소로는 못 간다(모든 연결이 검사 프록시를 지난다). 거절하면 봇이 그렇게 듣는다.
      await run('browser_open', { url: `http://127.0.0.1:${s.port}/` });
      const again = run('browser_handoff', { reason: '한 번 더' });
      const r2 = await pending();
      await call('POST', `${h}/${r2.id}/start`, token);
      await call('POST', `${h}/${r2.id}/input`, token, at(250, 650));
      await new Promise((r) => setTimeout(r, 500));
      await call('POST', `${h}/${r2.id}/deny`, token);
      assert.match(await again, /거절/);
      assert.ok(!s.hits.some((x) => x.startsWith('localhost')), s.hits.join());

      // 6) 사람이 넣은 글은 이벤트·HTTP 응답·콘솔에 없다.
      for (const [where, text] of [
        ['이벤트', JSON.stringify(events)],
        ['HTTP 응답', responses.join('\n')],
        ['콘솔', logged.join('\n')],
      ] as const)
        assert.ok(!text.includes(WORD), `${where}에 사람 입력이 있다`);
    } finally {
      view?.close();
      Object.assign(console, original);
      await manager.closeAll();
      await new Promise((r) => app.server.close(r));
      db.close();
      await s.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('사람이 친 글: 짧아도(2자) 칸을 마치면 가리고, 친 뒤로는 봇이 새로 열기 전까지 스크린샷을 주지 않는다', async () => {
  const { profile } = fakeContext();
  const { svc, ask } = service();
  const { wait, id } = ask(profile);
  svc.start(id);
  await svc.input(id, { type: 'text', text: '7' });
  await svc.input(id, { type: 'text', text: '3' });
  await svc.input(id, { type: 'click', x: 0.5, y: 0.5 });
  svc.done(id);
  assert.equal((await wait).status, 'returned');
  const out = await profile.current();
  assert.ok(!out.includes('73'), `짧은 값이 남았다: ${out}`);
  await assert.rejects(profile.screenshot(), code('secret_on_screen'));
  await profile.close();
});

test('화면: 처음 화면 연결이 실패하면 탭 구독과 세션을 정리하고 오류를 돌려준다(나중 탭에서 화면을 켜지 않는다)', async () => {
  const { context, pages, sessions, gate, profile } = fakeContext();
  const base = context.listenerCount('page');
  gate.fail = true;
  await assert.rejects(
    profile.screencast(() => {}),
    /Target closed/,
  );
  assert.equal(context.listenerCount('page'), base, '화면 요청의 탭 구독이 남지 않는다');
  gate.fail = false;
  pages.push(fakePage());
  context.emit('page', pages[1]);
  await ticks();
  assert.equal(sessions.length, 0, '끊긴 화면 요청이 새 탭에서 세션을 만들지 않는다');
  await profile.close();
});

test('화면 보내기: 쓰기가 밀린 동안에는 최신 프레임 하나만 두었다가 drain 뒤에 보낸다(마지막 화면을 버리지 않는다)', () => {
  const res = Object.assign(new EventEmitter(), {
    writableNeedDrain: false,
    destroyed: false,
    writableEnded: false,
  });
  const sent: number[] = [];
  const frame = latestFrame<number>(res, (f) => sent.push(f));
  frame(1);
  res.writableNeedDrain = true;
  frame(2);
  frame(3);
  assert.deepEqual(sent, [1], '밀린 동안에는 보내지 않는다');
  res.writableNeedDrain = false;
  frame(4);
  assert.deepEqual(sent, [1], 'drain 전에는 순서를 지키려 바로 보내지 않는다');
  res.emit('drain');
  assert.deepEqual(sent, [1, 4], '가장 최신 프레임 하나만 보낸다');
  assert.equal(res.listenerCount('drain'), 0);
  res.writableNeedDrain = true;
  frame(5);
  res.writableEnded = true;
  res.emit('drain');
  assert.deepEqual(sent, [1, 4], '끝난 응답에는 보내지 않는다');
});

test('사람이 칸 안에서 커서를 옮겨 고치면(13 → ← → 2) 칸의 실제 값(123)을 가린다', async () => {
  const { profile, pages } = fakeContext();
  const page = pages[0] as ReturnType<typeof fakePage>;
  const { svc, ask } = service();
  const { wait, id } = ask(profile);
  svc.start(id);
  await svc.input(id, { type: 'text', text: '13' });
  await svc.input(id, { type: 'key', key: 'ArrowLeft' });
  page.field = '123'; // 커서 앞에 2를 넣으면 칸에는 123이 남는다
  await svc.input(id, { type: 'text', text: '2' });
  await svc.input(id, { type: 'click', x: 0.5, y: 0.5 });
  svc.done(id);
  assert.equal((await wait).status, 'returned');
  const out = await profile.current();
  assert.ok(!out.includes('123'), `고친 칸의 값이 남았다: ${out}`);
  await profile.close();
});

test('화면: 화면 켜기가 실패하거나 멈추면 탭 닫힘 구독도 뗀다(같은 탭에서 여러 번 열어도 쌓이지 않는다)', async () => {
  const { pages, gate, profile } = fakeContext();
  const page = pages[0] as ReturnType<typeof fakePage>;
  const base = page.listenerCount('close');
  for (let i = 0; i < 3; i++) await (await profile.screencast(() => {}))();
  assert.equal(page.listenerCount('close'), base, '멈춘 뒤 남지 않는다');
  gate.failStart = true;
  await assert.rejects(
    profile.screencast(() => {}),
    /Target closed/,
  );
  assert.equal(page.listenerCount('close'), base, '켜기가 실패해도 남지 않는다');
  await profile.close();
});

/** 넘겨받아 입력을 넣고 돌려준 뒤 봇이 읽는 글 */
async function typedThenRead(
  steps: (
    svc: ReturnType<typeof service>['svc'],
    id: number,
    page: ReturnType<typeof fakePage>,
  ) => Promise<void>,
) {
  const { profile, pages } = fakeContext();
  const page = pages[0] as ReturnType<typeof fakePage>;
  const { svc, ask } = service();
  const { wait, id } = ask(profile);
  svc.start(id);
  await steps(svc, id, page);
  if (svc.get(id)?.status === 'active') svc.done(id);
  assert.equal((await wait).status, 'returned');
  const out = await profile.current();
  await profile.close();
  return out;
}

test('사람이 칸 안에서 Delete·Home·End로 고쳐도(1234 → ←← Delete → 124) 칸의 마지막 값을 가린다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    await svc.input(id, { type: 'text', text: '1234' });
    await svc.input(id, { type: 'key', key: 'Home' });
    await svc.input(id, { type: 'key', key: 'ArrowRight' });
    await svc.input(id, { type: 'key', key: 'ArrowRight' });
    page.field = '124';
    await svc.input(id, { type: 'key', key: 'Delete' });
    await svc.input(id, { type: 'key', key: 'End' });
    await svc.input(id, { type: 'click', x: 0.5, y: 0.5 });
  });
  assert.ok(!out.includes('124'), `Delete로 고친 값이 남았다: ${out}`);
});

test('마지막 입력을 넣는 사이 돌려줘도 그 입력 뒤 칸의 값(123)을 가린 다음 봇이 읽는다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    await svc.input(id, { type: 'text', text: '13' });
    await svc.input(id, { type: 'key', key: 'ArrowLeft' });
    let open = () => {};
    page.typeGate = new Promise((r) => {
      open = r;
    });
    page.field = '123';
    const last = svc.input(id, { type: 'text', text: '2' });
    await ticks();
    svc.done(id); // 입력이 도는 중에 돌려준다
    open();
    await last.catch(() => {});
  });
  assert.ok(!out.includes('123'), `돌려주기와 겹친 입력의 값이 남았다: ${out}`);
});

test('iframe 안의 칸을 고쳐도(13 → ← → 2) 그 프레임에서 칸의 값을 읽어 가린다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    page.frameField = '13';
    await svc.input(id, { type: 'text', text: '13' });
    await svc.input(id, { type: 'key', key: 'ArrowLeft' });
    page.frameField = '123';
    await svc.input(id, { type: 'text', text: '2' });
    await svc.input(id, { type: 'key', key: 'Enter' });
  });
  assert.ok(!out.includes('123'), `iframe 칸의 값이 남았다: ${out}`);
});

test('스크롤한 뒤 같은 칸을 Backspace로 고쳐도(123 → 스크롤 → 12) 고친 값을 가린다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    page.field = '123';
    await svc.input(id, { type: 'text', text: '123' });
    await svc.input(id, { type: 'scroll', dy: 0.2 });
    page.field = '12';
    await svc.input(id, { type: 'key', key: 'Backspace' });
  });
  assert.ok(!out.includes('12'), `스크롤 뒤 고친 값이 남았다: ${out}`);
});

test('칸이 앞의 많은 프레임(25개) 뒤 iframe에 있어도 그 칸의 값을 읽어 가린다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    page.emptyFrames = 25;
    page.frameField = '13';
    await svc.input(id, { type: 'text', text: '13' });
    await svc.input(id, { type: 'key', key: 'ArrowLeft' });
    page.frameField = '123';
    await svc.input(id, { type: 'text', text: '2' });
  });
  assert.ok(!out.includes('123'), `뒤쪽 프레임 칸의 값이 남았다: ${out}`);
});

test('미리 채워진 칸을 지나가기만 하면(사람이 고치지 않으면) 그 값은 가리지 않는다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    page.field = '42';
    await svc.input(id, { type: 'text', text: '42' });
    await svc.input(id, { type: 'key', key: 'Tab' });
    page.field = '서울';
    await svc.input(id, { type: 'key', key: 'Tab' });
    await svc.input(id, { type: 'key', key: 'Tab' });
  });
  assert.ok(out.includes('서울'), `고치지 않은 미리 채워진 값까지 가렸다: ${out}`);
});

test('칸을 고친 뒤 페이지가 포커스를 칸 밖으로 옮겨 칸을 찾지 못해도 직전에 읽은 고친 값(123)을 가린다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    await svc.input(id, { type: 'text', text: '13' });
    await svc.input(id, { type: 'key', key: 'ArrowLeft' });
    page.field = '123';
    await svc.input(id, { type: 'text', text: '2' });
    page.noFocus = true; // 방향키에 페이지가 포커스를 버튼으로 옮긴다
    await svc.input(id, { type: 'key', key: 'ArrowRight' });
  });
  assert.ok(!out.includes('123'), `포커스가 옮겨진 뒤 고친 값이 남았다: ${out}`);
});

test('멎은 iframe이 있어도 칸 값을 찾으면 바로, 못 찾아도 정해진 시간 안에 입력을 끝낸다', async () => {
  const out = await typedThenRead(async (svc, id, page) => {
    page.hungFrames = 2;
    page.field = '13';
    const t0 = Date.now();
    await svc.input(id, { type: 'text', text: '13' });
    await svc.input(id, { type: 'key', key: 'ArrowLeft' });
    page.field = '123';
    await svc.input(id, { type: 'text', text: '2' });
    assert.ok(Date.now() - t0 < 900, '찾은 값은 멎은 프레임을 기다리지 않는다');
    page.noFocus = true;
    const t1 = Date.now();
    await svc.input(id, { type: 'click', x: 0.5, y: 0.5 });
    assert.ok(Date.now() - t1 < 3000, '못 찾아도 시간이 지나면 끝난다');
  });
  assert.ok(!out.includes('123'), `값이 남았다: ${out}`);
});
