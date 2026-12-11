import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../src/compose.ts';
import { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { Router } from '../src/infra/http/router.ts';
import type { User } from '../src/modules/accounts/service.ts';
import { BROWSER_TOOLS as T } from '../src/modules/bots/permissions.ts';
import { BrowserManager, cookieDomain, type RefItem } from '../src/modules/browser/manager.ts';
import { UrlGuard } from '../src/modules/browser/proxy.ts';
import { browserTools, checkBrowserCall } from '../src/modules/browser/tools.ts';
import { registerLoginRoutes } from '../src/modules/logins/routes.ts';
import {
  type LoginEvent,
  type LoginRequest,
  LoginService,
  type LoginValues,
  loginPush,
  MAX_LOGIN_FAILURES,
} from '../src/modules/logins/service.ts';
import { Vault } from '../src/modules/vault/service.ts';
import { FakeRunner } from './fake-runner.ts';

/** 가짜 값. 모델·이벤트·로그·DB 원문 어디에도 나오면 안 된다. */
const USER = 'demo-user-7731';
const PASS = 'pw-Secret-9902';
const WRONG = 'wrong-Pass-5518';
const CODE = '482913';
const CHANGED = 'pw-Changed-6604';
const SECRETS = [USER, PASS, WRONG, CODE, CHANGED];
const noSecret = (where: string, text: string) => {
  for (const s of SECRETS) assert.ok(!text.includes(s), `${where}에 값(${s})이 있다`);
};

function service(opts: { key?: boolean; ttlMs?: number } = {}) {
  const db = openDb(':memory:');
  const add = db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'n', 'x', 0)");
  for (const email of ['a@example.invalid', 'b@example.invalid']) add.run(email);
  const vault = new Vault(db, opts.key === false ? undefined : randomBytes(32));
  const events: LoginEvent[] = [];
  const logins = new LoginService(db, 1, vault, { ttlMs: opts.ttlMs, notify: (e) => events.push(e) });
  return { db, vault, logins, events };
}
const LOGIN_FIELDS = [
  { name: 'username' as const, label: '아이디' },
  { name: 'password' as const, label: '비밀번호' },
];
const ask = (logins: LoginService, kind: 'login' | 'code' = 'login', origin = 'https://a.example') =>
  logins.ask({
    ...{ runId: 3, botId: 'assistant', kind, origin, title: '로그인' },
    fields: kind === 'login' ? LOGIN_FIELDS : [{ name: 'code', label: '인증 코드' }],
  });
const pendingId = (events: LoginEvent[]) =>
  (events.at(-1) as Extract<LoginEvent, { type: 'login_request' }>).request.id;
/** 요청을 만들고 값을 보내 answered로 둔다. 기다리던 쪽이 받은 값도 돌려준다. */
async function answered(
  logins: LoginService,
  events: LoginEvent[],
  body: object = { username: USER, password: PASS },
) {
  const waiting = ask(logins);
  const id = pendingId(events);
  logins.answer(id, body);
  return { id, values: ((await waiting) as { values: LoginValues }).values };
}
const decided = (e: AppError) => e.code === 'already_decided';

test('요청: 값은 기다리던 쪽에만 메모리로 넘기고, 요청·이벤트에는 사이트·칸만 있다. 틀린 값 오류에도 값이 없다', async () => {
  const { logins, events } = service();
  const waiting = ask(logins);
  const id = pendingId(events);
  const req = logins.get(id) as LoginRequest;
  assert.deepEqual(
    [req.status, req.origin, req.site, req.kind, req.runId, req.fields],
    ['pending', 'https://a.example', 'a.example', 'login', 3, LOGIN_FIELDS],
  );
  for (const body of [{ username: USER }, { username: USER, password: PASS, save: 'all' }, null])
    assert.throws(
      () => logins.answer(id, body),
      (e: AppError) => e.kind === 'invalid' && !SECRETS.some((s) => e.message.includes(s)),
    );
  assert.equal(logins.answer(id, { username: USER, password: PASS, save: 'password' })?.status, 'answered');
  assert.deepEqual(await waiting, {
    id,
    values: { kind: 'login', username: USER, password: PASS, save: 'password' },
  });
  assert.throws(
    () => logins.answer(id, { username: USER, password: PASS }),
    (e: AppError) => e.code === 'already_decided',
  );
  noSecret('이벤트', JSON.stringify(events));
});

test('회원 분리: 같은 DB·금고에서도 다른 회원은 요청·저장 로그인을 보거나, 답하거나, 거절하거나, 지울 수 없다', async () => {
  const { db, vault, logins, events } = service();
  const o = 'https://a.example';
  const waiting = ask(logins);
  const id = pendingId(events);
  logins.record('assistant', o, true, { save: 'password', username: USER, password: PASS });
  const savedId = logins.listSaved()[0]?.id as number;
  const other = new LoginService(db, 2, vault);
  assert.equal(other.get(id), undefined);
  assert.deepEqual(other.list(), []);
  assert.equal(other.answer(id, { username: USER, password: PASS }), undefined);
  assert.equal(other.deny(id), undefined);
  assert.equal(other.saved(savedId), undefined);
  assert.deepEqual(other.listSaved(), []);
  assert.equal(other.remove(savedId), undefined);
  assert.equal(other.savedPassword('assistant', o), undefined);
  // 첫 회원의 요청·저장 로그인은 그대로다.
  assert.equal(logins.get(id)?.status, 'pending');
  assert.deepEqual(logins.savedPassword('assistant', o), { username: USER, password: PASS });
  assert.equal(logins.deny(id)?.status, 'denied');
  assert.equal(((await waiting) as { status: string }).status, 'denied');
});

test('저장: password면 아이디·비밀번호를 끝 4자 힌트 없이 봉인하고 그 origin에서만 꺼낸다. session이면 저장한 값을 지운다', () => {
  const { db, logins } = service();
  const long = `${PASS}-long-enough-0001`;
  logins.record('assistant', 'https://a.example', true, { save: 'password', username: USER, password: long });
  assert.deepEqual(logins.savedPassword('assistant', 'https://a.example'), {
    username: USER,
    password: long,
  });
  for (const other of ['http://a.example', 'https://a.example:8443', 'https://b.a.example'])
    assert.equal(logins.savedPassword('assistant', other), undefined, other);
  assert.equal(logins.savedPassword('researcher', 'https://a.example'), undefined, '다른 봇');
  const rows = db.prepare('SELECT name, hint, sealed FROM secrets').all() as { hint: string | null }[];
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.hint === null));
  noSecret('secrets 행', JSON.stringify(rows.map((r) => Buffer.from(Object.values(r).join('')).toString())));
  assert.equal(logins.listSaved()[0]?.save, 'password');
  logins.record('assistant', 'https://a.example', true, { save: 'session', username: USER, password: PASS });
  assert.equal(logins.savedPassword('assistant', 'https://a.example'), undefined);
  assert.equal((db.prepare('SELECT count(*) n FROM secrets').get() as { n: number }).n, 0);
});

test('저장: 아이디·비밀번호·저장 방식은 한 번에 바뀌고, 비밀번호 쓰기가 실패하면 예전 값이 모두 남는다', () => {
  const { vault, logins } = service();
  const o = 'https://a.example';
  const old = { username: 'old-user', password: `${PASS}-old-0001` };
  logins.record('assistant', o, true, { save: 'password', ...old });
  const put = vault.put.bind(vault);
  vault.put = (userId, name, value, now, withHint) => {
    if (name.endsWith('password')) throw new Error('disk full');
    return put(userId, name, value, now, withHint);
  };
  assert.throws(
    () =>
      logins.record('assistant', o, true, {
        save: 'password',
        username: 'new-user',
        password: `${PASS}-new-0002`,
      }),
    /disk full/,
  );
  assert.deepEqual(
    logins.savedPassword('assistant', o),
    old,
    '새 아이디와 예전 비밀번호가 한 쌍으로 남지 않는다',
  );
  assert.equal(logins.listSaved()[0]?.save, 'password');
});

test('서버 키가 없으면 비밀번호 저장 답은 503, 세션 저장·인증 코드는 된다', async () => {
  const { logins, events } = service({ key: false });
  void ask(logins);
  assert.throws(
    () => logins.answer(pendingId(events), { username: USER, password: PASS, save: 'password' }),
    (e: AppError) => e.code === 'secrets_unavailable',
  );
  assert.throws(
    () => logins.answer(pendingId(events), { username: USER, password: 'pw\udc00x' }),
    (e: AppError) => e.code === 'bad_login',
  );
  assert.equal(logins.answer(pendingId(events), { username: USER, password: PASS })?.status, 'answered');
  const code = ask(logins, 'code');
  assert.throws(
    () => logins.answer(pendingId(events), { code: '12 34' }),
    (e: AppError) => e.code === 'bad_code',
  );
  // 짝 없는 서로게이트가 든 값은 받지 않는다(칸에 넣거나 가릴 때 오류가 난다).
  assert.throws(
    () => logins.answer(pendingId(events), { code: '12\ud80034' }),
    (e: AppError) => e.code === 'bad_code',
  );
  logins.answer(pendingId(events), { code: ` ${CODE} ` });
  assert.deepEqual(((await code) as { values: unknown }).values, { kind: 'code', code: CODE });
});

test('거절·만료되면 기다리던 쪽이 그 상태로 풀리고, 서버가 다시 뜨면 남은 요청을 닫는다', async () => {
  const { db, logins, events } = service({ ttlMs: 20 });
  const denied = ask(logins);
  assert.equal(logins.deny(pendingId(events))?.status, 'denied');
  assert.equal(((await denied) as { status: string }).status, 'denied');
  const expired = await ask(logins);
  assert.equal((expired as { status: string }).status, 'expired');
  // 타이머가 먼저 expired로 닫은 요청에 틀린 값(빈 값)으로 답해도 입력 오류가 아니라 이미 끝났다고 답한다.
  assert.throws(
    () => logins.answer(expired.id, { username: '', password: '' }),
    (e: AppError) => e.code === 'already_decided',
  );
  // 만료 타이머가 늦어져 아직 pending이어도 기한이 지났으면 값을 넘기지 않고 expired로 닫는다.
  const late = ask(logins);
  const lateId = pendingId(events);
  const due = logins.get(lateId)?.expiresAt ?? 0;
  // 입력이 틀려도(빈 값) 기한이 지났으면 입력 오류가 아니라 만료로 답한다.
  assert.throws(
    () => logins.answer(lateId, { username: '', password: '' }, due),
    (e: AppError) => e.code === 'already_decided' && /기한이 지난/.test(e.message),
  );
  assert.equal(((await late) as { status: string }).status, 'expired');
  assert.equal(logins.get(lateId)?.status, 'expired');
  assert.throws(
    () => logins.answer(expired.id, { username: USER, password: PASS }),
    (e: AppError) => e.code === 'already_decided',
  );
  // 기다리는 쪽이 없는 pending(다른 프로세스가 남김)에 답하면 값을 받지 않고 409로 닫는다.
  void ask(logins);
  const orphan = new LoginService(db, 1, new Vault(db, randomBytes(32)));
  assert.throws(
    () => orphan.answer(pendingId(events), { username: USER, password: PASS }),
    (e: AppError) => e.code === 'already_decided',
  );
  assert.equal(logins.get(pendingId(events))?.status, 'expired');
  // 서버가 다시 뜨면 남은 pending·answered를 닫는다.
  void ask(logins);
  assert.equal(new LoginService(db, 0, new Vault(db, undefined)).expireStale(), 1);
  assert.equal(logins.list({ status: 'pending' }).length, 0);
});

test(`연속 ${MAX_LOGIN_FAILURES}번 실패하면 멈추고 알린다. 성공하면 0으로, 지우면 풀린다`, () => {
  const { logins, events } = service();
  const o = 'https://a.example';
  assert.equal(logins.record('assistant', o, false), 1);
  assert.equal(logins.record('assistant', o, true), 0);
  for (let i = 1; i <= MAX_LOGIN_FAILURES; i++) logins.record('assistant', o, false);
  assert.equal(logins.blocked('assistant', o), true);
  assert.equal(logins.blocked('researcher', o), false, '봇마다 따로 센다');
  const blocked = events.filter((e) => e.type === 'login_blocked');
  assert.equal(blocked.length, 1);
  const saved = logins.listSaved()[0];
  assert.deepEqual([saved?.save, saved?.failures, saved?.blocked], ['session', 3, true]);
  logins.remove(saved?.id as number);
  assert.equal(logins.blocked('assistant', o), false);
});

test('검사: 인증 코드 ref는 마지막 읽기의 입력칸이어야 하고 비밀번호 칸이면 거절. 로그인 도구 입력에는 값이 없다', () => {
  const items: RefItem[] = [
    { ref: 'e1', role: 'textbox', name: '인증 코드', password: false, editable: true },
    { ref: 'e2', role: 'textbox', name: '비밀번호', password: true, editable: true },
    { ref: 'e3', role: 'button', name: '확인', password: false, editable: false },
  ];
  const manager = {
    peek: () => ({
      refOf: (r: string) => ({ url: 'https://a.example/otp', item: items.find((i) => i.ref === r) }),
    }),
  } as unknown as BrowserManager;
  const ctx = { manager, userId: 1, botId: 'assistant' };
  assert.deepEqual(checkBrowserCall(ctx, T.login, { bot: 'x' }, 'assistant'), {
    input: { bot: 'assistant' },
  });
  assert.deepEqual(checkBrowserCall(ctx, T.code, {}, 'assistant'), { input: { bot: 'assistant' } });
  assert.ok('input' in (checkBrowserCall(ctx, T.code, { ref: 'e1' }, 'assistant') ?? {}));
  assert.ok('deny' in (checkBrowserCall(ctx, T.code, { ref: 'e2' }, 'assistant') ?? {}));
  assert.ok('deny' in (checkBrowserCall(ctx, T.code, { ref: 'e3' }, 'assistant') ?? {}));
});

// ---- 실제 브라우저(Chromium)와 로컬 데모 사이트로 전체 흐름을 본다 ----
const hasBrowser = await chromium.launch().then(
  (b) => b.close().then(() => true),
  () => false,
);
const real = { skip: hasBrowser ? false : 'Chromium이 없어서 건너뜀(npx playwright install chromium)' };

/**
 * 로컬 데모 사이트: 로그인 폼, 세션 쿠키, 틀린 비밀번호 거절, 선택적 인증 코드 단계.
 * /me는 이름만, /echo는 로그인 아이디를 그대로 보여 준다(가리기 확인용).
 */
async function demoSite() {
  const sessions = new Set<string>();
  const pending = new Set<string>();
  const state = { otp: false, password: PASS };
  const page = (title: string, body: string) =>
    `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
  const loginForm = (err = '') =>
    page(
      '데모 로그인',
      `${err ? `<p>${err}</p>` : ''}<form method="post" action="/login">
       <label for="u">아이디</label><input id="u" name="username" autocomplete="username">
       <label for="p">비밀번호</label><input id="p" type="password" name="password">
       <button>로그인</button></form>`,
    );
  const otpForm = (err = '') =>
    page(
      '인증 코드',
      `${err ? `<p>${err}</p>` : ''}<form method="post" action="/otp">
       <label for="c">인증 코드</label><input id="c" name="otp" autocomplete="one-time-code" inputmode="numeric">
       <button>확인</button></form>`,
    );
  const cookie = (req: http.IncomingMessage, name: string) =>
    (req.headers.cookie ?? '')
      .split('; ')
      .map((c) => c.split('='))
      .find(([k]) => k === name)?.[1];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const form = new URLSearchParams(body);
    const html = (s: string, headers: http.OutgoingHttpHeaders = {}) =>
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(s);
    const go = (to: string, setCookie?: string) =>
      res.writeHead(302, { location: to, ...(setCookie ? { 'set-cookie': setCookie } : {}) }).end();
    const sid = () => {
      const id = randomBytes(8).toString('hex');
      sessions.add(id);
      return `sid=${id}; Path=/; Max-Age=3600; HttpOnly`;
    };
    const url = req.url ?? '/';
    if (url === '/login' && req.method === 'POST') {
      if (form.get('username') !== USER || form.get('password') !== state.password)
        return html(loginForm('아이디 또는 비밀번호가 맞지 않아요.'));
      if (!state.otp) return go('/me', sid());
      const pre = randomBytes(8).toString('hex');
      pending.add(pre);
      return go('/otp', `pre=${pre}; Path=/; HttpOnly`);
    }
    if (url === '/otp' && req.method === 'POST') {
      const pre = cookie(req, 'pre');
      if (!pre || !pending.has(pre) || form.get('otp') !== CODE) return html(otpForm('코드가 맞지 않아요.'));
      pending.delete(pre);
      return go('/me', sid());
    }
    if (url === '/otp') return html(otpForm());
    if (url === '/login') return html(loginForm());
    const id = cookie(req, 'sid');
    if (!id || !sessions.has(id)) return go('/login');
    // 아이디를 보여 주는 페이지는 브라우저 캐시에 남지 않게 한다(아래 프로필 검사는 서버가 넣은 값이 남는지 본다).
    if (url === '/echo')
      return html(page('아이디', `<p>로그인 아이디: ${USER}</p>`), { 'cache-control': 'no-store' });
    html(page('내 정보', '<h1>내 정보</h1><p>이름: 데모 사용자</p><p>등급: 골드</p>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    ...{ port, origin: `http://127.0.0.1:${port}`, sessions, state },
    close: () => new Promise((r) => server.close(r)),
  };
}

test(
  '실제 브라우저: 로그인 요청 → 앱이 값 전송 → 서버가 넣고 저장 → 다시 뜬 뒤 묻지 않음, 다른 사이트 거절, 3번 실패 멈춤, 인증 코드. 값은 어디에도 남지 않는다',
  real,
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-login-'));
    const logged: string[] = [];
    const original = { log: console.log, error: console.error, warn: console.warn };
    for (const level of ['log', 'error', 'warn'] as const)
      console[level] = (...args: unknown[]) => logged.push(args.map(String).join(' '));
    const a = await demoSite();
    const b = await demoSite();
    const manager = new BrowserManager({
      root: path.join(dir, 'browser'),
      guard: new UrlGuard({ allowPrivateHosts: ['127.0.0.1'] }),
    });
    const config = {
      ...loadConfig({ SIGNUP_CODE: 'signup-code-123456' }),
      dataDir: dir,
      secretsKey: randomBytes(32),
    };
    const db = openDb(dir);
    const app = createApp(config, db, new FakeRunner(), { browser: manager });
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(app.server.address() as net.AddressInfo).port}`;
    const http_: string[] = [];
    const call = async (method: string, p: string, body?: unknown, token = '') => {
      const r = await fetch(`${base}${p}`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await r.text();
      http_.push(raw);
      return { status: r.status, body: JSON.parse(raw) as Record<string, unknown> };
    };
    try {
      const signup = {
        email: 'me@example.invalid',
        password: 'password-1',
        signupCode: 'signup-code-123456',
      };
      const token = (await call('POST', '/v1/auth/signup', signup)).body.token as string;
      const user = app.accounts.authenticate(`Bearer ${token}`);
      assert.ok(user);
      const scope = app.scope(user);
      const events: { type: string; data: unknown }[] = [];
      scope.events.subscribe(undefined, (e) => events.push(e));
      const results: string[] = [];
      const tools = browserTools({
        manager,
        userId: user.id,
        botId: 'assistant',
        logins: scope.logins,
        runId: 9,
      });
      const run = async (name: string, args: Record<string, unknown> = {}) => {
        const t = tools.find((x) => x.name === name);
        const handler = t?.handler as (a: Record<string, unknown>, extra: unknown) => Promise<unknown>;
        const r = (await handler({ ...args, bot: 'assistant' }, {})) as { content: { text: string }[] };
        const text = r.content.map((c) => c.text).join('\n');
        results.push(text);
        return text;
      };
      const pendingReq = async () => {
        for (let i = 0; i < 100; i++) {
          const last = events.filter((e) => e.type === 'login_request').at(-1)?.data as
            | { request: LoginRequest }
            | undefined;
          if (last?.request.status === 'pending') return last.request;
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('로그인 요청 이벤트가 오지 않았다');
      };
      const answer = (id: number, body: unknown) => call('POST', `/v1/logins/requests/${id}`, body, token);
      const p = await manager.session(user.id, 'assistant');

      // 1) 로그인 화면을 읽으면 browser_login을 쓰라고 알린다. 요청 → 앱이 값 보냄(비밀번호도 저장) → 로그인.
      await run('browser_open', { url: `${a.origin}/login` });
      assert.match(await run('browser_read'), /browser_login을 부르세요/);
      let doing = run('browser_login');
      let req = await pendingReq();
      assert.deepEqual([req.origin, req.kind, req.fields, req.runId], [a.origin, 'login', LOGIN_FIELDS, 9]);
      assert.deepEqual(
        (await call('GET', '/v1/logins/requests?status=pending', undefined, token)).body.requests,
        [req],
      );
      const sent = await answer(req.id, { username: USER, password: PASS, save: 'password' });
      assert.equal((sent.body.request as LoginRequest).status, 'answered');
      assert.match(await doing, /로그인했어요[\s\S]*내 정보[\s\S]*데모 사용자/);
      await run('browser_open', { url: `${a.origin}/echo` });
      assert.match(
        results.at(-1) as string,
        /로그인 아이디: \[가림\]/,
        '페이지가 아이디를 보여도 모델에게는 가린다',
      );
      const saved = (await call('GET', '/v1/logins', undefined, token)).body.logins as { save: string }[];
      assert.deepEqual(
        saved.map((s) => s.save),
        ['password'],
      );
      // 저장 로그인의 사용 기록: 그 봇·사이트의 요청(값 없이)
      const used = await call(
        'GET',
        `/v1/logins/${(saved[0] as { id?: number }).id}/requests`,
        undefined,
        token,
      );
      assert.deepEqual(
        (used.body.requests as LoginRequest[]).map((r) => [r.origin, r.botId, r.runId, r.status]),
        [[a.origin, 'assistant', 9, 'succeeded']],
      );
      assert.equal((await call('GET', '/v1/logins/9999/requests', undefined, token)).status, 404);
      assert.equal(
        events
          .filter((e) => e.type === 'login_request')
          .map((e) => (e.data as { request: LoginRequest }).request.status)
          .join(),
        'pending,answered,succeeded',
      );

      // 2) 다시 띄워도(브라우저를 닫아도) 쿠키로 로그인돼 있다. 세션이 끝나면 저장한 값으로 묻지 않고 다시 로그인한다.
      // 쉬던 브라우저가 닫힌 것처럼 이 봇의 브라우저만 닫는다(closeAll은 서버 종료라 그 뒤로는 띄우지 않는다).
      await manager.peek(user.id, 'assistant')?.close();
      const before = events.length;
      assert.match(await run('browser_open', { url: `${a.origin}/me` }), /내 정보/);
      a.sessions.clear();
      assert.match(await run('browser_open', { url: `${a.origin}/me` }), /데모 로그인/);
      assert.match(await run('browser_login'), /저장한 로그인으로 로그인했어요[\s\S]*내 정보/);
      assert.equal(events.length, before, '묻지 않았다(요청 이벤트 없음)');
      // 저장한 값으로 다시 로그인한 것도 사용 기록에 남는다(칸 목록이 비어 있음: 묻지 않고 넣음).
      const usedAgain = await call(
        'GET',
        `/v1/logins/${(saved[0] as { id?: number }).id}/requests`,
        undefined,
        token,
      );
      assert.deepEqual(
        (usedAgain.body.requests as LoginRequest[])
          .slice(0, 2)
          .map((r) => [r.status, r.fields.length, r.decidedAt !== null]),
        [
          ['succeeded', 0, true],
          ['succeeded', 2, true],
        ],
      );

      // 2-1) 사이트 비밀번호가 바뀌었다: 저장한 값으로 넣어 보다 실패(1번 셈) → 사용자에게 묻고, 새 값으로 로그인·저장.
      a.state.password = CHANGED;
      a.sessions.clear();
      await run('browser_open', { url: `${a.origin}/me` });
      doing = run('browser_login');
      req = await pendingReq();
      assert.equal(req.origin, a.origin);
      const aLogin = async () =>
        (
          (await call('GET', '/v1/logins', undefined, token)).body.logins as {
            origin: string;
            failures: number;
          }[]
        ).find((l) => l.origin === a.origin);
      assert.equal((await aLogin())?.failures, 1, '저장 값 실패를 센다');
      await answer(req.id, { username: USER, password: CHANGED, save: 'password' });
      assert.match(await doing, /로그인했어요[\s\S]*내 정보/);
      assert.equal((await aLogin())?.failures, 0);
      assert.deepEqual(scope.logins.savedPassword('assistant', a.origin), {
        username: USER,
        password: CHANGED,
      });

      // 3) 다른 사이트(포트만 다름)에는 저장한 값을 넣지 않고 새로 묻는다. 사용자가 거절. 다른 origin으로 넣기는 거절.
      await run('browser_open', { url: `${b.origin}/login` });
      doing = run('browser_login');
      req = await pendingReq();
      assert.equal(req.origin, b.origin);
      await call('POST', `/v1/logins/requests/${req.id}/deny`, undefined, token);
      assert.match(await doing, /거절/);
      const q = await manager.session(user.id, 'assistant');
      await assert.rejects(q.fillLogin(a.origin, USER, PASS), (e: AppError) => e.code === 'origin_mismatch');
      assert.equal(b.sessions.size, 0);

      // 4) 틀린 비밀번호 3번 → 멈춤(알림). 그 뒤에는 묻지도 넣지도 않는다. 저장 로그인을 지우면 풀린다.
      for (let i = 1; i <= MAX_LOGIN_FAILURES; i++) {
        doing = run('browser_login');
        req = await pendingReq();
        await answer(req.id, { username: USER, password: WRONG });
        const out = await doing;
        if (i < MAX_LOGIN_FAILURES) assert.match(out, new RegExp(`연속 실패 ${i}/3번`));
        else assert.match(out, /3번 연속 실패해서 멈췄어요/);
      }
      const blocked = events.filter((e) => e.type === 'login_blocked');
      assert.equal(blocked.length, 1);
      const n = events.length;
      assert.match(await run('browser_login'), /멈췄어요/);
      assert.equal(events.length, n);
      const bLogin = (
        (await call('GET', '/v1/logins', undefined, token)).body.logins as { id: number; origin: string }[]
      ).find((l) => l.origin === b.origin);
      assert.equal((await call('DELETE', `/v1/logins/${bLogin?.id}`, undefined, token)).status, 200);

      // 5) 인증 코드 단계: 비밀번호 뒤 코드 칸이 나오면 browser_code로 한 번 받아 넣는다(저장하지 않는다).
      b.state.otp = true;
      await run('browser_open', { url: `${b.origin}/login` });
      doing = run('browser_login');
      req = await pendingReq();
      await answer(req.id, { username: USER, password: PASS, save: 'session' });
      assert.match(await doing, /로그인했어요[\s\S]*인증 코드/);
      doing = run('browser_code');
      req = await pendingReq();
      assert.deepEqual([req.kind, req.fields], ['code', [{ name: 'code', label: '인증 코드' }]]);
      await answer(req.id, { code: CODE });
      assert.match(await doing, /인증 코드를 넣었어요[\s\S]*내 정보/);
      assert.equal(b.sessions.size, 1);
      void q;
      void p;

      // 6) 값 누출 검사: 모델에게 간 도구 결과, 이벤트, HTTP 응답(요청 본문 말고), 콘솔, DB 파일 원문.
      await manager.closeAll();
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      noSecret('도구 결과', results.join('\n'));
      noSecret('이벤트', JSON.stringify(events));
      noSecret('HTTP 응답', http_.join('\n'));
      noSecret('콘솔', logged.join('\n'));
      for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('agent.db')))
        noSecret(`DB 파일 ${f}`, fs.readFileSync(path.join(dir, f)).toString('latin1'));
      // 봇 브라우저 프로필(쿠키, 자동 완성, 비밀번호 관리자 등)에도 남지 않는다.
      const files = fs.readdirSync(path.join(dir, 'browser'), { recursive: true, withFileTypes: true });
      for (const f of files.filter((x) => x.isFile())) {
        const file = path.join(f.parentPath, f.name);
        const buf = fs.readFileSync(file);
        noSecret(`프로필 ${path.relative(dir, file)}`, `${buf.toString('latin1')}${buf.toString('utf16le')}`);
      }
    } finally {
      Object.assign(console, original);
      await manager.closeAll();
      await new Promise((r) => app.server.close(r));
      db.close();
      await a.close();
      await b.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
test('저장 로그인 지우기: 쿠키를 먼저 지우고, 못 지우면 409로 답하고 저장 로그인을 남긴다. 남의 것은 404이고 쿠키를 건드리지 않는다', async () => {
  const { db, vault, logins } = service();
  const other = new LoginService(db, 2, vault);
  const users: Record<string, User> = {
    'Bearer t': { id: 1, email: 'a@example.invalid', name: 'n', createdAt: 0 },
    'Bearer u': { id: 2, email: 'b@example.invalid', name: 'n', createdAt: 0 },
  };
  const router = new Router<User>((h) => users[h ?? ''] ?? null);
  const calls: [number, string, string][] = [];
  let fail: Error | undefined;
  registerLoginRoutes(router, {
    scope: (u) => ({ logins: u.id === 1 ? logins : other }),
    clearCookies: async (userId, botId, origin) => {
      calls.push([userId, botId, origin]);
      if (fail) throw fail;
    },
  });
  const server = http.createServer(router.handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const del = async (id: number, token = 't') => {
    const r = await fetch(`${base}/v1/logins/${id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    });
    return [r.status, ((await r.json()) as { error?: { code: string } }).error?.code ?? 'ok'];
  };
  try {
    logins.record('assistant', 'https://a.example', true);
    logins.record('researcher', 'https://b.example:8443', true);
    const [b, a] = logins.listSaved();
    assert.deepEqual(await del(a?.id ?? 0, 'u'), [404, 'not_found'], '다른 회원');
    assert.deepEqual(calls, [], '남의 것이면 쿠키를 건드리지 않는다');
    assert.deepEqual(await del(a?.id ?? 0), [200, 'ok']);
    assert.deepEqual(calls, [[1, 'assistant', 'https://a.example']]);
    assert.deepEqual(await del(a?.id ?? 0), [404, 'not_found'], '이미 지운 것');
    assert.equal(calls.length, 1);
    // 브라우저가 바쁘면 그 오류(409)를 그대로, 알 수 없는 브라우저 오류는 다시 할 수 있는 409로 답하고 행은 남긴다.
    fail = new AppError('conflict', 'browser_busy', '봇 브라우저가 바빠요.');
    assert.deepEqual(await del(b?.id ?? 0), [409, 'browser_busy']);
    fail = new Error('브라우저 오류');
    assert.deepEqual(await del(b?.id ?? 0), [409, 'cookies_not_cleared']);
    assert.deepEqual(calls.at(-1), [1, 'researcher', 'https://b.example:8443']);
    assert.deepEqual(
      logins.listSaved().map((l) => l.id),
      [b?.id],
    );
    fail = undefined;
    assert.deepEqual(await del(b?.id ?? 0), [200, 'ok'], '다시 하면 지워진다');
    assert.deepEqual(logins.listSaved(), []);
  } finally {
    server.close();
  }
});

test('쿠키 도메인: origin 호스트와 상위 도메인(두 마디 이상)만 맞고, 하위·비슷한 도메인·한 마디 도메인은 맞지 않는다', () => {
  const re = cookieDomain('https://a.example:8443');
  for (const d of ['a.example', '.a.example']) assert.ok(re.test(d), d);
  for (const d of ['b.a.example', 'xa.example', 'a.example.evil', 'aXexample', 'example', '.example'])
    assert.ok(!re.test(d), d);
  // app.example.com이 .example.com 쿠키로 로그인했으면 그 쿠키도 지운다(지운 뒤 로그인한 채 남지 않게).
  const app = cookieDomain('https://app.example.com');
  for (const d of ['app.example.com', '.app.example.com', '.example.com']) assert.ok(app.test(d), d);
  // example.com 호스트 전용 쿠키(앞 점 없음)는 app.example.com에 보내지지 않으니 지우지 않는다.
  for (const d of [
    'example.com',
    'com',
    '.com',
    'b.example.com',
    '.b.example.com',
    'x.app.example.com',
    'evil-example.com',
    'example.com.evil',
  ])
    assert.ok(!app.test(d), d);
  for (const [o, d] of [
    ['http://localhost:3000', 'localhost'],
    ['http://127.0.0.1:8080', '127.0.0.1'],
  ] as const) {
    assert.ok(cookieDomain(o).test(d), d);
    assert.ok(!cookieDomain(o).test('0.0.1'), `${o} 상위`);
  }
});

test('결과: ok는 실패를 0으로 하고 저장 방식을 남긴다. failed는 +1, error는 세지 않는다. 이미 끝난 요청은 기록·알림 없이 409', async () => {
  const { logins, events } = service();
  const o = 'https://a.example';
  const failures = () => logins.listSaved()[0]?.failures ?? 0;
  assert.throws(
    () => logins.finish(9999, 'ok'),
    (e: AppError) => e.code === 'not_found',
  );
  // 아직 답하지 않은 요청에는 결과를 남기지 않는다.
  void ask(logins);
  const pending = pendingId(events);
  assert.throws(() => logins.finish(pending, 'failed'), decided);
  assert.equal(failures(), 0);
  logins.deny(pending);

  let r = await answered(logins, events);
  assert.equal(logins.finish(r.id, 'failed', r.values).status, 'failed');
  assert.equal(failures(), 1);
  const seen = events.length;
  assert.throws(() => logins.finish(r.id, 'failed', r.values), decided);
  assert.throws(() => logins.finish(r.id, 'ok', r.values), decided);
  assert.equal(failures(), 1, '결과가 두 번 와도 한 번만 센다');
  assert.equal(events.length, seen, '알림도 한 번만');
  assert.equal(logins.get(r.id)?.status, 'failed');

  r = await answered(logins, events);
  assert.equal(logins.finish(r.id, 'error', r.values).status, 'failed');
  assert.equal(failures(), 1, 'error는 실패로 세지 않는다');

  r = await answered(logins, events, { username: USER, password: PASS, save: 'password' });
  const done = logins.finish(r.id, 'ok', r.values);
  assert.deepEqual([done.status, done.failures, done.blocked], ['succeeded', 0, false]);
  assert.deepEqual(logins.savedPassword('assistant', o), { username: USER, password: PASS });
  const last = events.at(-1) as Extract<LoginEvent, { type: 'login_request' }>;
  assert.deepEqual([last.request.id, last.request.status], [r.id, 'succeeded']);
  noSecret('이벤트', JSON.stringify(events));
});

test('결과 기록이 실패하면(서버 키가 바뀜) 요청을 answered에 두지 않고 failed로 닫아 알린 뒤 그 오류를 던진다', async () => {
  const { db, logins } = service();
  // 원래 키로 회원 키를 만들어 둔다.
  logins.record('assistant', 'https://b.example', true, { save: 'password', username: USER, password: PASS });
  const events: LoginEvent[] = [];
  const moved = new LoginService(db, 1, new Vault(db, randomBytes(32)), { notify: (e) => events.push(e) });
  const r = await answered(moved, events, { username: USER, password: PASS, save: 'password' });
  assert.throws(
    () => moved.finish(r.id, 'ok', r.values),
    (e: AppError) => e.code === 'secrets_key_mismatch' && !SECRETS.some((s) => e.message.includes(s)),
  );
  assert.equal(moved.get(r.id)?.status, 'failed');
  const last = events.at(-1) as Extract<LoginEvent, { type: 'login_request' }>;
  assert.deepEqual([last.request.id, last.request.status], [r.id, 'failed']);
  const site = moved.listSaved().find((l) => l.origin === 'https://a.example');
  assert.equal(site?.failures ?? 0, 0, '키 문제는 로그인 실패로 세지 않는다');
  assert.throws(() => moved.finish(r.id, 'ok', r.values), decided);
  noSecret('이벤트', JSON.stringify(events));
});

test('푸시: 사이트 이름·주소·값을 싣지 않고, 기다리는 요청과 멈춤만 알린다', async () => {
  const { logins, events } = service();
  const host = 'private-bank.example';
  const o = `https://${host}`;
  const waiting = logins.ask({
    ...{ runId: 3, botId: 'assistant', kind: 'login', origin: o, title: `${host} 로그인` },
    fields: LOGIN_FIELDS,
  });
  const id = pendingId(events);
  logins.answer(id, { username: USER, password: PASS });
  await waiting;
  logins.finish(id, 'failed');
  for (let i = 1; i < MAX_LOGIN_FAILURES; i++) logins.record('assistant', o, false);
  void logins.ask({
    ...{ runId: 3, botId: 'assistant', kind: 'code', origin: o, title: host },
    fields: [{ name: 'code', label: '인증 코드' }],
  });
  const pushes = events.map((e) => loginPush(e, '비서')).filter((p) => p !== null);
  assert.deepEqual(
    pushes.map((p) => [p.data.type, p.body]),
    [
      ['login_request', '사이트 로그인이 필요해요'],
      ['login_blocked', `로그인이 ${MAX_LOGIN_FAILURES}번 연속 실패해서 멈췄어요`],
      ['login_request', '인증 코드가 필요해요'],
    ],
  );
  for (const p of pushes) {
    const text = JSON.stringify(p);
    assert.ok(!text.includes('private-bank'), `푸시에 사이트 이름이 있다: ${text}`);
    noSecret('푸시', text);
  }
});

test('서버가 다시 뜨면 넣는 중(answered)이던 요청은 failed로, 기다리던(pending) 요청은 expired로 닫는다', async () => {
  const { db, logins, events } = service();
  const r = await answered(logins, events);
  void ask(logins);
  const pending = pendingId(events);
  assert.equal(new LoginService(db, 0, new Vault(db, undefined)).expireStale(5), 2);
  assert.deepEqual([logins.get(r.id)?.status, logins.get(r.id)?.decidedAt], ['failed', 5]);
  assert.equal(logins.get(pending)?.status, 'expired');
  assert.deepEqual(logins.listSaved(), [], '재시작은 로그인 실패로 세지 않는다');
  assert.throws(() => logins.finish(r.id, 'ok', r.values), decided);
});

test('저장한 값으로 넣은 로그인도 사용 기록에 남는다: 값 없이, 끝난 상태로, 앱 카드·알림 없이', () => {
  const { logins, events } = service();
  const o = 'https://a.example';
  logins.logSaved({ runId: 7, botId: 'assistant', origin: o, title: '로그인' }, true, 1000);
  logins.logSaved({ runId: 8, botId: 'assistant', origin: o, title: '로그인' }, false, 2000);
  logins.logSaved({ runId: 9, botId: 'researcher', origin: o, title: '로그인' }, true, 3000);
  const used = logins.list({ botId: 'assistant', origin: o });
  assert.deepEqual(
    used.map((r) => [r.runId, r.status, r.fields.length, r.decidedAt]),
    [
      [8, 'failed', 0, 2000],
      [7, 'succeeded', 0, 1000],
    ],
  );
  assert.equal(logins.list({ status: 'pending' }).length, 0, '앱 카드(대기 요청)로 보이지 않는다');
  assert.equal(events.length, 0, '알림을 보내지 않는다');
});
