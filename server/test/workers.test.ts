import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { AppError } from '../src/core/errors.ts';
import { openDb } from '../src/infra/db.ts';
import { MAX_PROJECTS, ProjectStore } from '../src/modules/projects/store.ts';
import { MAX_WORKERS, OFFLINE_AFTER_MS, Workers } from '../src/modules/workers/service.ts';
import { FakeRunner } from './fake-runner.ts';

/** 회원 1·2와 주입 시계를 쓰는 작업자 서비스. 보낸 이벤트는 events에 쌓인다. */
function setup() {
  const db = openDb(':memory:');
  const add = db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'x', 'h', 0)");
  for (const e of ['a', 'b']) add.run(`${e}@example.invalid`);
  const clock = { t: 1_000_000 };
  const events: [number, string, unknown][] = [];
  const workers = new Workers(db, {
    now: () => clock.t,
    publish: (userId, type, data) => events.push([userId, type, data]),
  });
  return { db, clock, events, workers };
}

/** fn이 이 code의 AppError를 던지는지 확인한다. */
const fails = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e) => e instanceof AppError && e.code === code);
const bearer = (t: string) => `Bearer ${t}`;

test('토큰: 원문은 만들 때 한 번만 주고 DB에는 해시만 둔다. 다시 만들면 예전 토큰은 바로 무효다', () => {
  const { db, workers } = setup();
  const { worker, token } = workers.create(1, { name: ' 맥북 ' });
  assert.match(token, /^wk_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(worker, {
    id: worker.id,
    name: '맥북',
    online: false,
    lastSeenAt: null,
    connectedAt: null,
    info: null,
  });
  const row = db.prepare('SELECT * FROM workers WHERE id = ?').get(worker.id) as Record<string, unknown>;
  assert.equal(row.token_hash, createHash('sha256').update(token).digest('hex'));
  assert.ok(!Object.values(row).includes(token));
  assert.ok(!JSON.stringify(workers.list(1)).includes(token));
  assert.deepEqual(workers.authenticate(bearer(token)), { id: worker.id, userId: 1 });
  const next = workers.rotate(1, worker.id);
  assert.notEqual(next, token);
  assert.equal(workers.authenticate(bearer(token)), null);
  assert.deepEqual(workers.authenticate(bearer(next)), { id: worker.id, userId: 1 });
  // 접두어가 없는 토큰(회원 세션 토큰 모양)은 작업자 토큰으로 보지 않는다.
  assert.equal(workers.authenticate(bearer(next.slice(3))), null);
  assert.equal(workers.authenticate(undefined), null);
});

test('살아 있음: 마지막 하트비트에서 90초까지 켜짐, 넘으면 꺼짐. 이벤트는 바뀔 때만 한 번씩', () => {
  const { clock, events, workers } = setup();
  const { worker } = workers.create(1, { name: 'mini' });
  const id = worker.id;
  assert.deepEqual(workers.heartbeat({ id, userId: 1 }, { info: { os: 'darwin', hostname: 'mini' } }), {
    ok: true,
    serverTime: clock.t,
  });
  clock.t += 30_000;
  workers.heartbeat({ id, userId: 1 }, {});
  assert.deepEqual(events, [[1, 'worker', { id, online: true }]]);
  assert.deepEqual(workers.get(1, id)?.info, { os: 'darwin', hostname: 'mini' });

  clock.t += OFFLINE_AFTER_MS;
  workers.sweep();
  assert.equal(workers.get(1, id)?.online, true);
  assert.equal(events.length, 1);
  clock.t += 1;
  assert.equal(workers.get(1, id)?.online, false);
  workers.sweep();
  workers.sweep();
  assert.deepEqual(events.slice(1), [[1, 'worker', { id, online: false }]]);
  workers.heartbeat({ id, userId: 1 }, {});
  assert.deepEqual(events.slice(2), [[1, 'worker', { id, online: true }]]);
  assert.equal(workers.get(1, id)?.lastSeenAt, clock.t);
});

test('서버 재시작: 직전까지 켜져 있던 작업자가 꺼지면 꺼짐을 알리고, 다시 하트비트를 보내도 켜짐을 또 알리지 않는다', () => {
  const { db, clock, workers } = setup();
  const a = workers.create(1, { name: 'a' }).worker.id;
  const b = workers.create(1, { name: 'b' }).worker.id;
  workers.heartbeat({ id: a, userId: 1 }, {});
  workers.heartbeat({ id: b, userId: 1 }, {});
  const events: unknown[] = [];
  const again = new Workers(db, { now: () => clock.t, publish: (_u, _t, d) => events.push(d) });
  again.heartbeat({ id: b, userId: 1 }, {});
  clock.t += OFFLINE_AFTER_MS + 1;
  again.heartbeat({ id: b, userId: 1 }, {});
  again.sweep();
  assert.deepEqual(events, [{ id: a, online: false }]);
});

test('하트비트 info: 객체이고 2KB 이하만 받는다', () => {
  const { workers } = setup();
  const auth = { id: workers.create(1, { name: 'a' }).worker.id, userId: 1 };
  fails(() => workers.heartbeat(auth, { info: { blob: 'x'.repeat(2100) } }), 'bad_info');
  fails(() => workers.heartbeat(auth, { info: ['x'] }), 'bad_info');
  fails(() => workers.heartbeat(auth, null), 'bad_body');
  assert.equal(workers.get(1, auth.id)?.lastSeenAt, null);
});

test('스트림 연결: 연결도 켜짐으로 센다. 같은 작업자가 다시 붙거나 토큰을 바꾸거나 지우면 예전 연결을 닫는다', () => {
  const { clock, events, workers } = setup();
  const { worker } = workers.create(1, { name: 'a' });
  const auth = { id: worker.id, userId: 1 };
  const closed: string[] = [];
  const link = (name: string) => ({ close: () => closed.push(name) });
  const release1 = workers.connect(auth, link('1'));
  assert.equal(workers.get(1, worker.id)?.connectedAt, clock.t);
  assert.deepEqual(events, [[1, 'worker', { id: worker.id, online: true }]]);
  clock.t += 1;
  const release2 = workers.connect(auth, link('2'));
  assert.deepEqual(closed, ['1']);
  release1(); // 닫힌 예전 연결의 정리는 새 연결을 건드리지 않는다.
  assert.equal(workers.get(1, worker.id)?.connectedAt, clock.t);
  release2();
  assert.equal(workers.get(1, worker.id)?.connectedAt, null);
  workers.connect(auth, link('3'));
  workers.rotate(1, worker.id);
  workers.connect(auth, link('4'));
  workers.remove(1, worker.id);
  assert.deepEqual(closed, ['1', '3', '4']);
  assert.equal(events.length, 1);
});

test('작업자: 이름 검사, 이름 중복(대소문자 무시), 회원당 10대, 남의 작업자는 없는 것처럼', () => {
  const { workers } = setup();
  const mine = workers.create(1, { name: 'MacBook' }).worker;
  fails(() => workers.create(1, { name: 'macbook' }), 'name_taken');
  fails(() => workers.create(1, { name: ' ' }), 'bad_name');
  fails(() => workers.create(1, { name: 'x'.repeat(41) }), 'bad_name');
  assert.equal(workers.rename(1, mine.id, { name: 'macbook' }).name, 'macbook');
  // 회원마다 따로다.
  assert.equal(workers.create(2, { name: 'MacBook' }).worker.name, 'MacBook');
  assert.equal(workers.get(2, mine.id), undefined);
  fails(() => workers.rename(2, mine.id, { name: 'x' }), 'not_found');
  fails(() => workers.rotate(2, mine.id), 'not_found');
  assert.equal(workers.remove(2, mine.id), false);
  for (let i = workers.list(1).length; i < MAX_WORKERS; i++) workers.create(1, { name: `w${i}` });
  fails(() => workers.create(1, { name: '하나 더' }), 'worker_limit');
});

const P = { name: 'my-agent', repo: 'https://github.com/example/my-agent.git' };

test('프로젝트: 저장소 주소 형태·길이 검사, workerIds 교체, 남의 작업자 거절', () => {
  const { db, workers } = setup();
  const store = new ProjectStore(db, 1);
  const a = workers.create(1, { name: 'a' }).worker.id;
  const b = workers.create(1, { name: 'b' }).worker.id;
  const theirs = workers.create(2, { name: 'c' }).worker.id;
  const p = store.create({ ...P, rules: ' pnpm test 먼저 ', workerIds: [a, a] }, 1);
  assert.deepEqual(p, {
    id: p.id,
    ...P,
    rules: 'pnpm test 먼저',
    workerIds: [a],
    createdAt: 1,
    updatedAt: 1,
  });
  assert.deepEqual(store.update(p.id, { workerIds: [b, a] }, 2).workerIds, [a, b]);
  assert.deepEqual(store.update(p.id, { rules: '' }).workerIds, [a, b]);
  assert.deepEqual(store.update(p.id, { workerIds: [] }).workerIds, []);
  for (const repo of ['git@github.com:example/x.git', 'ssh://git@host/x.git'])
    assert.equal(store.create({ name: repo, repo }).repo, repo);
  for (const repo of [
    'http://github.com/x',
    'file:///etc',
    'https://a b',
    '',
    `https://${'x'.repeat(300)}`,
    3,
  ])
    fails(() => store.create({ ...P, name: 'r', repo }), 'bad_repo');
  fails(() => store.create({ ...P, name: 'r', rules: 'x'.repeat(4001) }), 'bad_rules');
  fails(() => store.create({ ...P, name: '' }), 'bad_name');
  fails(() => store.create({ ...P, name: 'r', workerIds: [theirs] }), 'unknown_worker');
  fails(() => store.create({ ...P, name: 'r', workerIds: ['1'] }), 'bad_workers');
  fails(() => store.create({ ...P, name: 'MY-AGENT' }), 'name_taken');
});

test('프로젝트: 작업자·프로젝트를 지우면 붙인 기록도 지워진다. 남의 프로젝트는 없는 것처럼, 회원당 30개', () => {
  const { db, workers } = setup();
  const store = new ProjectStore(db, 1);
  const a = workers.create(1, { name: 'a' }).worker.id;
  const b = workers.create(1, { name: 'b' }).worker.id;
  const p = store.create({ ...P, workerIds: [a, b] });
  workers.remove(1, a);
  assert.deepEqual(store.get(p.id)?.workerIds, [b]);
  assert.equal(store.remove(p.id), true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_workers').get()?.n, 0);

  const other = new ProjectStore(db, 2);
  const q = store.create(P);
  assert.equal(other.get(q.id), undefined);
  assert.deepEqual(other.list(), []);
  fails(() => other.update(q.id, { name: 'x' }), 'not_found');
  assert.equal(other.remove(q.id), false);
  for (let i = store.list().length; i < MAX_PROJECTS; i++) store.create({ ...P, name: `p${i}` });
  fails(() => store.create({ ...P, name: '하나 더' }), 'project_limit');
});

// --- HTTP

const SIGNUP = 'signup-code-123456';
const clock = { t: Date.now() };
const app = createApp(
  {
    signupCode: SIGNUP,
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    mainModel: 'sonnet',
    lightModel: 'haiku',
    userName: '사용자',
    timezone: 'UTC',
    corsOrigins: [],
    trustedProxies: [],
    maxConcurrentRuns: 3,
    routineDailyRunLimit: 100,
  },
  openDb(':memory:'),
  new FakeRunner(),
  { pingMs: 50, now: () => clock.t },
);
let base = '';
let me: Record<string, string> = {};
let you: Record<string, string> = {};

async function signup(email: string): Promise<Record<string, string>> {
  const r = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password-1', signupCode: SIGNUP }),
  });
  return { authorization: bearer(((await r.json()) as { token: string }).token) };
}

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  me = await signup('me@example.invalid');
  you = await signup('you@example.invalid');
});

after(() => {
  app.closeEvents();
  app.server.close();
  app.server.closeAllConnections();
});

const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

async function register(name: string): Promise<{ id: number; auth: Record<string, string> }> {
  const r = await call('POST', '/v1/workers', me, { name });
  const j = (await r.json()) as { worker: { id: number }; token: string };
  return { id: j.worker.id, auth: { authorization: bearer(j.token) } };
}

/** SSE 응답을 조건이 맞을 때까지(또는 서버가 닫을 때까지) 읽는다. */
async function readSse(r: Response, until: (raw: string) => boolean): Promise<string> {
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let raw = '';
  while (!until(raw)) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return raw;
}

test('HTTP: 회원 토큰과 작업자 토큰은 서로의 경로에서 401이다', async () => {
  const w = await register('토큰 확인');
  assert.equal((await call('GET', '/v1/workers', w.auth)).status, 401);
  assert.equal((await call('GET', '/v1/me', w.auth)).status, 401);
  assert.equal((await call('POST', '/v1/worker/heartbeat', me, {})).status, 401);
  assert.equal((await call('GET', '/v1/worker/stream', me)).status, 401);
  assert.equal((await call('POST', '/v1/worker/heartbeat', {}, {})).status, 401);
  const hb = await call('POST', '/v1/worker/heartbeat', w.auth, { info: { os: 'darwin' } });
  assert.deepEqual(await hb.json(), { ok: true, serverTime: clock.t });
  const list = (await (await call('GET', '/v1/workers', me)).json()) as {
    workers: Record<string, unknown>[];
  };
  assert.deepEqual(
    list.workers.find((x) => x.id === w.id),
    {
      id: w.id,
      name: '토큰 확인',
      online: true,
      lastSeenAt: clock.t,
      connectedAt: null,
      info: { os: 'darwin' },
    },
  );
  // 다시 만들면 예전 토큰은 401, 새 토큰은 된다.
  const rot = (await (await call('POST', `/v1/workers/${w.id}/token`, me)).json()) as { token: string };
  assert.equal((await call('POST', '/v1/worker/heartbeat', w.auth, {})).status, 401);
  assert.equal(
    (await call('POST', '/v1/worker/heartbeat', { authorization: bearer(rot.token) }, {})).status,
    200,
  );
});

test('HTTP: 스트림은 hello를 보내고, 다시 붙으면 예전 연결을, 지우면 열린 연결을 닫는다', async () => {
  const w = await register('스트림');
  const first = await call('GET', '/v1/worker/stream', w.auth);
  assert.equal(first.status, 200);
  const firstRead = readSse(first, () => false); // 서버가 닫아야만 끝난다
  const second = await call('GET', '/v1/worker/stream', w.auth);
  const firstRaw = await firstRead;
  assert.match(firstRaw, new RegExp(`event: hello\ndata: {"workerId":${w.id},"heartbeatSec":30}`));
  const secondRead = readSse(second, (raw) => raw.includes(': ping'));
  assert.match(await secondRead, /event: hello/);
  const third = await call('GET', '/v1/worker/stream', w.auth);
  const thirdRead = readSse(third, () => false);
  assert.equal((await call('DELETE', `/v1/workers/${w.id}`, me)).status, 200);
  assert.match(await thirdRead, /event: hello/);
  assert.equal((await call('GET', '/v1/worker/stream', w.auth)).status, 401);
});

test('HTTP: 켜짐·꺼짐이 바뀌면 회원 이벤트 채널로 worker 이벤트가 온다', async () => {
  const w = await register('이벤트');
  const live = await call('GET', '/v1/events', me);
  const reading = readSse(live, (raw) => raw.includes('"online":false'));
  await call('POST', '/v1/worker/heartbeat', w.auth, {});
  await call('POST', '/v1/worker/heartbeat', w.auth, {});
  clock.t += OFFLINE_AFTER_MS + 1;
  app.workers.sweep();
  const got = (await reading).split('\n').filter((l) => l.includes(`"id":${w.id}`));
  assert.deepEqual(got, [`data: {"id":${w.id},"online":true}`, `data: {"id":${w.id},"online":false}`]);
});

test('HTTP: 남의 작업자·프로젝트는 404, 검증 실패는 400, 이름 중복은 409', async () => {
  const w = await register('격리');
  for (const [m, p] of [
    ['PATCH', `/v1/workers/${w.id}`],
    ['DELETE', `/v1/workers/${w.id}`],
    ['POST', `/v1/workers/${w.id}/token`],
  ] as const)
    assert.equal((await call(m, p, you, { name: 'x' })).status, 404);
  assert.equal((await call('POST', '/v1/workers', me, { name: '격리' })).status, 409);
  const created = await call('POST', '/v1/projects', me, { ...P, workerIds: [w.id] });
  const { project } = (await created.json()) as { project: { id: number; workerIds: number[] } };
  assert.deepEqual(project.workerIds, [w.id]);
  assert.equal((await call('PATCH', `/v1/projects/${project.id}`, you, { name: 'x' })).status, 404);
  assert.equal((await call('DELETE', `/v1/projects/${project.id}`, you)).status, 404);
  assert.equal((await call('POST', '/v1/projects', you, { ...P, workerIds: [w.id] })).status, 400);
  assert.equal((await call('POST', '/v1/projects', me, { ...P, repo: 'ftp://x' })).status, 400);
  assert.deepEqual(
    ((await (await call('GET', '/v1/projects', you)).json()) as { projects: unknown[] }).projects,
    [],
  );
  assert.equal((await call('DELETE', `/v1/projects/${project.id}`, me)).status, 200);
});
