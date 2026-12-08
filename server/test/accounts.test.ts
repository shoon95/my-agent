import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/compose.ts';
import type { AppError } from '../src/core/errors.ts';
import { MIGRATIONS, openDb } from '../src/infra/db.ts';
import { Accounts, hashPassword, LoginLimiter, verifyPassword } from '../src/modules/accounts/service.ts';
import { Store } from '../src/modules/messages/store.ts';
import { FakeRunner } from './fake-runner.ts';

const CODE = 'signup-code-123456';
const me = { email: 'Me@Example.invalid', password: 'password-1', name: '상훈', signupCode: CODE };

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return (e as AppError).code;
  }
}

test('가입 코드가 맞아야 가입하고, 이메일·비밀번호를 검사한다', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  assert.equal(await code(acc.signup({ ...me, signupCode: 'wrong' })), 'bad_signup_code');
  assert.equal(await code(acc.signup({ ...me, email: 'nope' })), 'bad_email');
  assert.equal(await code(acc.signup({ ...me, password: 'short' })), 'weak_password');
  const { user, token } = await acc.signup(me);
  assert.equal(user.email, 'me@example.invalid');
  assert.ok(token.length > 30);
  assert.equal(await code(acc.signup({ ...me, email: 'ME@example.invalid' })), 'email_taken');
});

test('본문이 객체가 아니거나 칸에 문자열이 아닌 값이 오면 400', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  assert.equal(await code(acc.signup(null)), 'bad_body');
  assert.equal(await code(acc.login(null)), 'bad_body');
  // 객체가 '[object Object]'(15자) 비밀번호로 가입되지 않는다
  assert.equal(await code(acc.signup({ ...me, password: {} })), 'bad_field');
});

test('여러 기기에서 동시에 로그인하고, 한 기기만 로그아웃할 수 있다', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  const phone = (await acc.signup({ ...me, device: '폰' })).token;
  const tablet = (await acc.login({ email: me.email, password: me.password, device: '태블릿' })).token;
  assert.notEqual(phone, tablet);
  assert.equal(acc.authenticate(`Bearer ${phone}`)?.name, '상훈');
  assert.deepEqual(
    acc
      .sessions(1)
      .map((s) => s.device)
      .sort(),
    ['태블릿', '폰'],
  );
  acc.logout(`Bearer ${phone}`);
  assert.equal(acc.authenticate(`Bearer ${phone}`), null);
  assert.ok(acc.authenticate(`Bearer ${tablet}`));
});

test('틀린 비밀번호와 없는 이메일은 같은 답이고, 없는 이메일도 해시 계산을 한다', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  await acc.signup(me);
  assert.equal(await code(acc.login({ email: me.email, password: 'wrong-pass' })), 'bad_login');
  const t0 = performance.now();
  assert.equal(await code(acc.login({ email: 'other@example.invalid', password: 'x' }, 'c2')), 'bad_login');
  // 가짜 해시로 scrypt를 돌리므로 바로 끝나지 않는다(가입 여부를 시간으로 알 수 없게)
  assert.ok(performance.now() - t0 > 5);
  assert.equal(acc.authenticate('Bearer nope'), null);
  assert.equal(acc.authenticate(undefined), null);
});

test('같은 이메일로 5번 틀리면 15분 동안 막고, 시간이 지나면 다시 열린다', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  await acc.signup(me);
  const now = 1_000_000;
  for (let i = 0; i < LoginLimiter.LIMIT; i++) {
    assert.equal(await code(acc.login({ email: me.email, password: 'bad' }, `c${i}`, now)), 'bad_login');
  }
  assert.equal(
    await code(acc.login({ email: me.email, password: me.password }, 'c9', now)),
    'too_many_attempts',
  );
  const later = now + LoginLimiter.WINDOW_MS + 1;
  assert.ok((await acc.login({ email: me.email, password: me.password }, 'c9', later)).token);
});

test('같은 곳에서 여러 이메일로 계속 틀려도 막는다', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  for (let i = 0; i < LoginLimiter.LIMIT; i++) {
    await code(acc.login({ email: `u${i}@example.invalid`, password: 'x' }, 'same-ip', 1));
  }
  assert.equal(
    await code(acc.login({ email: 'new@example.invalid', password: 'x' }, 'same-ip', 2)),
    'too_many_attempts',
  );
});

test('동시에 몰려온 시도도 제한을 넘지 못한다(확인과 동시에 센다)', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  await acc.signup(me);
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      code(acc.login({ email: me.email, password: `bad-${i}` }, `c${i}`, 5)),
    ),
  );
  assert.equal(results.filter((r) => r === 'bad_login').length, LoginLimiter.LIMIT);
  assert.equal(results.filter((r) => r === 'too_many_attempts').length, 12 - LoginLimiter.LIMIT);
});

test('로그인에 성공한 시도는 접속 주소 제한에 쌓이지 않는다', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  await acc.signup(me);
  for (let i = 0; i < LoginLimiter.LIMIT + 2; i++) {
    assert.ok((await acc.login({ email: me.email, password: me.password }, 'home', 10)).token);
  }
});

test('같은 이메일로 동시에 가입하면 하나만 되고 나머지는 409(email_taken)', async () => {
  const acc = new Accounts(openDb(':memory:'), CODE);
  const results = await Promise.all(
    [acc.signup(me), acc.signup(me)].map((p) =>
      p.then(
        () => 'ok',
        (e) => e.code,
      ),
    ),
  );
  assert.deepEqual(results.sort(), ['email_taken', 'ok']);
});

test('비밀번호는 원문 없이 scrypt 해시로만 저장한다', async () => {
  const h = await hashPassword('password-1');
  assert.match(h, /^scrypt\$/);
  assert.ok(!h.includes('password-1'));
  assert.equal(await verifyPassword('password-1', h), true);
  assert.equal(await verifyPassword('password-2', h), false);
  assert.equal(await verifyPassword('x', 'plain'), false);
});

test('회원끼리 대화·기억·봇·할 일이 섞이지 않는다', async () => {
  const app = createApp(
    {
      signupCode: CODE,
      port: 0,
      host: '127.0.0.1',
      dataDir: ':memory:',
      mainModel: 'sonnet',
      lightModel: 'haiku',
      userName: '',
      timezone: 'UTC',
      corsOrigins: ['http://localhost:8081'],
      trustedProxies: [],
      maxConcurrentRuns: 3,
      routineDailyRunLimit: 100,
    },
    openDb(':memory:'),
    new FakeRunner(),
  );
  const a = (await app.accounts.signup(me)).user;
  const b = (await app.accounts.signup({ ...me, email: 'b@example.invalid', name: '가족' })).user;
  const sa = app.scope(a);
  const sb = app.scope(b);
  await sa.chat.send('A의 비밀');
  sa.memory.apply([{ op: 'add', content: 'A는 커피를 좋아한다', category: 'preference' }], new Set());
  sa.bots.create({ name: 'Mailer', title: '메일', description: '메일 정리' });
  sa.tasks.start('researcher', 'assistant', 'A의 일', '');
  assert.equal(sb.store.listMessages('assistant').length, 0);
  assert.equal(sb.memory.list().length, 0);
  assert.equal(sb.bots.get('mailer'), undefined);
  assert.equal(sb.tasks.list().length, 0);
  assert.equal(sb.store.usageSince(0).requests, 0);
  assert.equal(sb.memory.remove(sa.memory.list()[0].id), false);
  assert.equal(sa.memory.list().length, 1);
  assert.equal(app.scope(a), sa);
  assert.equal(sb.bots.list().length, 3);
});

test('세션 지우기는 그 회원의 세션만 지운다', () => {
  const db = openDb(':memory:');
  const a = new Store(db, 1);
  const b = new Store(db, 2);
  a.setSession('assistant', 'sa');
  b.setSession('assistant', 'sb');
  a.clearSession('assistant');
  assert.equal(a.getSession('assistant'), undefined);
  assert.equal(b.getSession('assistant'), 'sb');
});

test('계정 도입 전 데이터는 첫 가입자 것으로 옮기고, 예전 세션은 비운다(작업 폴더가 바뀌어 이어 갈 수 없다)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mig-'));
  const old = openDb(dir, MIGRATIONS.slice(0, 4));
  old
    .prepare(
      "INSERT INTO messages(role, text, bot_id, created_at) VALUES ('user', '예전 대화', 'assistant', 1)",
    )
    .run();
  old
    .prepare(
      "INSERT INTO bots(id, name, title, description, system_prompt, tools, model, builtin, created_at, updated_at) VALUES ('researcher', '리서처', '조사', 'd', 'p', '[]', 'sonnet', 1, 1, 1)",
    )
    .run();
  old.prepare("INSERT INTO kv(k, v) VALUES ('session:assistant', 's-old')").run();
  old.close();
  const db = openDb(dir);
  const first = (await new Accounts(db, CODE).signup(me)).user;
  assert.equal(first.id, 1);
  const row = db.prepare('SELECT user_id, text FROM messages').get() as { user_id: number; text: string };
  assert.deepEqual({ ...row }, { user_id: 1, text: '예전 대화' });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kv WHERE k LIKE 'session:%'").get()?.n, 0);
  assert.equal((db.prepare('SELECT user_id FROM bots').get() as { user_id: number }).user_id, 1);
  db.close();
});
