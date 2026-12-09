import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { AppError } from '../src/core/errors.ts';
import { openDb } from '../src/infra/db.ts';
import { Router } from '../src/infra/http/router.ts';
import type { User } from '../src/modules/accounts/service.ts';
import { cookieDomain } from '../src/modules/browser/manager.ts';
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

/** 가짜 값. 모델·이벤트·로그·DB 원문 어디에도 나오면 안 된다. */
const USER = 'demo-user-7731';
const PASS = 'pw-Secret-9902';
const WRONG = 'wrong-Pass-5518';
const CODE = '482913';
const SECRETS = [USER, PASS, WRONG, CODE];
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
  assert.equal(logins.answer(pendingId(events), { username: USER, password: PASS })?.status, 'answered');
  const code = ask(logins, 'code');
  assert.throws(
    () => logins.answer(pendingId(events), { code: '12 34' }),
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
  const server = createServer(router.handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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
