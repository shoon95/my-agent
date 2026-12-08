import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { AppError } from '../src/core/errors.ts';
import { openDb } from '../src/infra/db.ts';
import { Router } from '../src/infra/http/router.ts';
import type { User } from '../src/modules/accounts/service.ts';
import { cookieDomain } from '../src/modules/browser/manager.ts';
import { registerLoginRoutes } from '../src/modules/logins/routes.ts';
import {
  type LoginEvent,
  type LoginRequest,
  LoginService,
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
  assert.equal(new LoginService(service().db, 2, service().vault).get(id), undefined, '다른 회원');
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

test('저장 로그인 지우기: 그 봇·사이트 쿠키 지우기를 부르고, 쿠키 지우기가 실패해도 지우기는 끝낸다', async () => {
  const { logins } = service();
  const me: User = { id: 1, email: 'a@example.invalid', name: 'n', createdAt: 0 };
  const router = new Router<User>((h) => (h === 'Bearer t' ? me : null));
  const calls: [number, string, string][] = [];
  let fail = false;
  registerLoginRoutes(router, {
    scope: () => ({ logins }),
    clearCookies: async (userId, botId, origin) => {
      calls.push([userId, botId, origin]);
      if (fail) throw new Error('브라우저 오류');
    },
  });
  const server = createServer(router.handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const del = (id: number) =>
    fetch(`${base}/v1/logins/${id}`, { method: 'DELETE', headers: { authorization: 'Bearer t' } });
  try {
    logins.record('assistant', 'https://a.example', true);
    logins.record('researcher', 'https://b.example:8443', true);
    const [b, a] = logins.listSaved();
    assert.equal((await del(a?.id ?? 0)).status, 200);
    assert.deepEqual(calls, [[1, 'assistant', 'https://a.example']]);
    assert.equal((await del(a?.id ?? 0)).status, 404, '이미 지운 것');
    fail = true;
    const r = await del(b?.id ?? 0);
    assert.deepEqual([r.status, await r.json()], [200, { ok: true }]);
    assert.deepEqual(calls[1], [1, 'researcher', 'https://b.example:8443']);
    assert.deepEqual(logins.listSaved(), []);
  } finally {
    server.close();
  }
});

test('쿠키 도메인: origin 호스트와 앞 점 붙은 것만 맞고, 하위·비슷한 도메인은 맞지 않는다', () => {
  const re = cookieDomain('https://a.example:8443');
  for (const d of ['a.example', '.a.example']) assert.ok(re.test(d), d);
  for (const d of ['b.a.example', 'xa.example', 'a.example.evil', 'aXexample']) assert.ok(!re.test(d), d);
});
