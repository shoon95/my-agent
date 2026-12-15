import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { type GateCall, ToolPolicy } from '../src/adapters/claude/runner.ts';
import { createApp } from '../src/compose.ts';
import { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import type { ToolGrant } from '../src/modules/bots/permissions.ts';
import { BotRegistry } from '../src/modules/bots/registry.ts';
import {
  ACCEPT_MS,
  type Job,
  type JobOffer,
  Jobs,
  MAX_ACTIVE_JOBS,
  MAX_NO_ACCEPT,
} from '../src/modules/jobs/service.ts';
import { checkJobCall, JOB_TOOLS, jobToolKit, jobTools } from '../src/modules/jobs/tools.ts';
import { ProjectStore } from '../src/modules/projects/store.ts';
import { OFFLINE_AFTER_MS, Workers } from '../src/modules/workers/service.ts';
import { FakeRunner } from './fake-runner.ts';

const REPO = 'https://github.com/example/app.git';

/** 회원 1·2, 주입 시계, 작업자 서비스와 작업 서비스. 보낸 회원 이벤트·결과 보고·작업자 스트림 이벤트를 쌓는다. */
function setup() {
  const db = openDb(':memory:');
  const add = db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'x', 'h', 0)");
  for (const e of ['a', 'b']) add.run(`${e}@example.invalid`);
  const clock = { t: 1_000_000 };
  const events: [number, string, Job & { message?: unknown }][] = [];
  const reports: [number, Job, string][] = [];
  const workers = new Workers(db, { now: () => clock.t, publish: () => {} });
  const jobs = new Jobs(db, {
    now: () => clock.t,
    workers,
    publish: (u, type, data) => events.push([u, type, data as Job]),
    report: (u, job, text) => {
      reports.push([u, job, text]);
      return { id: 99, role: 'assistant', text, botId: job.botId, source: 'job', createdAt: clock.t };
    },
  });
  const sent = new Map<number, [string, unknown][]>();
  const worker = (name: string, userId = 1) => workers.create(userId, { name }).worker.id;
  /** 작업자 스트림을 연다(라우트처럼 hello 뒤 ready). */
  const connect = (id: number, userId = 1) => {
    const got = sent.get(id) ?? [];
    sent.set(id, got);
    const auth = { id, userId };
    workers.connect(auth, { close() {}, send: (e, d) => got.push([e, d]) > 0 });
    jobs.ready(auth);
    return auth;
  };
  const beat = (...ids: number[]) => {
    for (const id of ids) workers.heartbeat({ id, userId: 1 }, {});
  };
  const offers = (id: number) =>
    (sent.get(id) ?? []).filter(([e]) => e === 'job').map(([, d]) => d as JobOffer);
  const project = (workerIds: number[], name = 'app') =>
    new ProjectStore(db, 1).create({ name, repo: REPO, rules: 'pnpm test', workerIds }).id;
  const start = (title = '오타 고치기', p: string | number = 'app') =>
    jobs.create(1, 'developer', { project: p, title, instruction: 'README 오타를 고친다' });
  return { db, clock, events, reports, workers, jobs, sent, worker, connect, beat, offers, project, start };
}

/** fn이 이 code의 AppError를 던지는지 확인한다. */
const fails = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e) => e instanceof AppError && e.code === code);

test('배정: 켜져 있고 스트림이 열린 한가한 작업자에게 준다. 다 바쁘면 queued, 작업자가 붙으면 그때 준다', () => {
  const s = setup();
  const a = s.worker('a');
  const b = s.worker('b');
  const outside = s.worker('프로젝트 밖');
  s.project([a, b]);
  s.connect(outside);
  s.beat(b); // 하트비트만 있고 스트림이 없으면 받을 수 없다.
  s.connect(a);
  const first = s.start('첫째');
  assert.equal(first.workerId, a);
  assert.equal(first.status, 'queued');
  assert.deepEqual(s.offers(a), [
    {
      id: first.id,
      repo: { name: 'app', url: REPO, rules: 'pnpm test' },
      branch: `agent/job-${first.id}`,
      title: '첫째',
      instruction: 'README 오타를 고친다',
      resume: false,
      attempt: 1,
    },
  ]);
  // a는 이미 하나를 맡았고 b는 스트림이 없어서 둘째는 기다린다.
  const second = s.start('둘째');
  assert.equal(second.workerId, null);
  assert.equal(s.offers(outside).length, 0);
  s.connect(b);
  assert.equal(s.jobs.get(1, second.id)?.workerId, b);
  assert.equal(s.offers(b)[0]?.id, second.id);
  // 셋째는 둘 다 바빠 기다리다가, 하나가 끝나면 그 작업자에게 간다.
  const third = s.start('셋째');
  assert.equal(third.workerId, null);
  s.jobs.accept({ id: a, userId: 1 }, first.id);
  s.jobs.done({ id: a, userId: 1 }, first.id, { summary: '고침' });
  assert.equal(s.jobs.get(1, third.id)?.workerId, a);
  // 회원 이벤트: 만들 때(queued), 배정될 때마다 job 이벤트가 간다.
  assert.ok(s.events.every(([u, type]) => u === 1 && type === 'job'));
  const seen = s.events.filter(([, , j]) => j.id === second.id).map(([, , j]) => `${j.status}:${j.workerId}`);
  assert.equal(seen.join(), `queued:null,queued:${b}`);
});

test('받기 시간 초과: 60초 안에 accept가 없으면 다른 작업자에게 넘기고(이어받기에 세지 않음), 3번이면 실패', () => {
  const s = setup();
  const a = s.worker('a');
  const b = s.worker('b');
  s.project([a, b]);
  s.connect(a);
  s.connect(b);
  const job = s.start();
  assert.equal(job.workerId, a);
  s.clock.t += ACCEPT_MS - 1;
  s.beat(a, b);
  s.jobs.sweep();
  assert.equal(s.jobs.get(1, job.id)?.workerId, a);
  s.clock.t += 1;
  s.jobs.sweep();
  const moved = s.jobs.get(1, job.id);
  assert.deepEqual([moved?.workerId, moved?.takeovers, moved?.status], [b, 0, 'queued']);
  assert.equal(
    s
      .offers(b)
      .map((o) => `${o.resume}:${o.attempt}`)
      .join(),
    'false:2',
  );
  // 늦게 온 a의 accept는 409
  fails(() => s.jobs.accept({ id: a, userId: 1 }, job.id), 'job_moved');
  for (let i = 1; i < MAX_NO_ACCEPT; i++) {
    s.clock.t += ACCEPT_MS;
    s.beat(a, b);
    s.jobs.sweep();
  }
  const failed = s.jobs.get(1, job.id);
  assert.equal(failed?.status, 'failed');
  assert.match(failed?.error ?? '', /받지 않았어요\(3번\)/);
  const tried = s.jobs.attempts(1, job.id).map((x) => `${x.workerId}:${x.endReason}`);
  assert.equal(tried.join(), `${a}:no_accept,${b}:no_accept,${a}:no_accept`);
  assert.match(s.reports.at(-1)?.[2] ?? '', /실패했어요: 컴퓨터가 작업을 받지 않았어요/);
});

test('이어받기: running 작업의 작업자가 꺼지면 다른 작업자가 resume으로 받고, 꺼졌던 작업자의 요청은 409', () => {
  const s = setup();
  const a = s.worker('a');
  const b = s.worker('b');
  s.project([a, b]);
  const authA = s.connect(a);
  const job = s.start();
  s.connect(b);
  s.jobs.accept(authA, job.id);
  s.jobs.progress(authA, job.id, { note: '절반', sha: 'abc1234' });
  assert.deepEqual(s.jobs.get(1, job.id)?.status, 'running');
  // a는 하트비트가 끊기고 b는 계속 보낸다.
  s.clock.t += OFFLINE_AFTER_MS;
  s.beat(b);
  s.jobs.sweep();
  assert.equal(s.jobs.get(1, job.id)?.workerId, a); // 90초까지는 켜짐
  s.clock.t += 1;
  s.jobs.sweep();
  const moved = s.jobs.get(1, job.id);
  assert.deepEqual(
    [moved?.status, moved?.workerId, moved?.takeovers, moved?.sha, moved?.note],
    ['queued', b, 1, 'abc1234', '절반'],
  );
  assert.equal(
    s
      .offers(b)
      .map((o) => `${o.id}:${o.resume}:${o.attempt}`)
      .join(),
    `${job.id}:true:2`,
  );
  for (const fn of [
    () => s.jobs.progress(authA, job.id, { note: 'x' }),
    () => s.jobs.done(authA, job.id, { summary: 'x' }),
    () => s.jobs.fail(authA, job.id, { reason: 'x' }),
  ])
    fails(fn, 'job_moved');
  // b는 받기 전에 진행·끝을 보낼 수 없다.
  fails(() => s.jobs.progress({ id: b, userId: 1 }, job.id, {}), 'not_accepted');
  s.jobs.accept({ id: b, userId: 1 }, job.id);
  const tried = s.jobs
    .attempts(1, job.id)
    .map((x) => `${x.workerId}:${x.endReason}:${x.acceptedAt !== null}`);
  assert.equal(tried.join(), `${a}:offline:true,${b}:null:true`);
});

test('A→B→A로 넘어간 뒤에는 이전 시도의 요청이 새 시도를 받거나 덮어쓸 수 없다', () => {
  const s = setup();
  const a = s.worker('a');
  const b = s.worker('b');
  s.project([a, b]);
  const authA = s.connect(a);
  const { id } = s.start();
  s.jobs.accept(authA, id, { attempt: 1 });
  s.clock.t += OFFLINE_AFTER_MS + 1;
  const authB = s.connect(b);
  s.jobs.sweep();
  s.jobs.accept(authB, id, { attempt: 2 });
  s.jobs.progress(authB, id, { attempt: 2, sha: 'b000001' });
  s.clock.t += OFFLINE_AFTER_MS + 1;
  s.connect(a);
  s.jobs.sweep();
  assert.equal(s.offers(a).at(-1)?.attempt, 3);
  for (const stale of [{ attempt: 1 }, {}]) {
    fails(() => s.jobs.accept(authA, id, stale), 'job_moved');
    fails(() => s.jobs.fail(authA, id, { ...stale, reason: '이전 실패' }), 'job_moved');
  }
  assert.equal(s.jobs.get(1, id)?.status, 'queued');
  s.jobs.accept(authA, id, { attempt: 3 });
  s.connect(a);
  assert.deepEqual(s.jobs.accept(authA, id, { attempt: 3 }), { ok: true });
  for (const stale of [{ attempt: 1 }, { attempt: 2 }, {}]) {
    fails(() => s.jobs.accept(authA, id, stale), 'job_moved');
    fails(() => s.jobs.progress(authA, id, { ...stale, sha: 'a000001' }), 'job_moved');
    fails(() => s.jobs.done(authA, id, { ...stale, summary: '이전 결과' }), 'job_moved');
    fails(() => s.jobs.fail(authA, id, { ...stale, reason: '이전 실패' }), 'job_moved');
  }
  assert.equal(s.jobs.get(1, id)?.sha, 'b000001');
  assert.equal(s.reports.length, 0);
  s.jobs.done(authA, id, { attempt: 3, summary: '새 결과', sha: 'a000003' });
  assert.equal(s.reports[0][1].sha, 'a000003');
});

test('이어받기 상한: 다른 작업자가 없으면 기다렸다가 원래 작업자가 돌아오면 다시 받고, 세 번째로 꺼지면 실패', () => {
  const s = setup();
  const a = s.worker('a');
  s.project([a]);
  const auth = s.connect(a);
  const job = s.start();
  s.jobs.accept(auth, job.id);
  for (let i = 1; i <= 2; i++) {
    s.clock.t += OFFLINE_AFTER_MS + 1;
    s.jobs.sweep();
    const waiting = s.jobs.get(1, job.id);
    assert.deepEqual([waiting?.status, waiting?.workerId, waiting?.takeovers], ['queued', null, i]);
    s.connect(a); // 다시 붙으면 기다리던 작업을 resume으로 받는다.
    assert.deepEqual([s.offers(a).at(-1)?.resume, s.jobs.get(1, job.id)?.workerId], [true, a]);
    s.jobs.accept(auth, job.id, { attempt: i + 1 });
  }
  s.clock.t += OFFLINE_AFTER_MS + 1;
  s.jobs.sweep();
  const failed = s.jobs.get(1, job.id);
  assert.deepEqual([failed?.status, failed?.takeovers], ['failed', 3]);
  assert.match(failed?.error ?? '', /이어받기 상한 2번/);
  s.connect(a);
  assert.equal(s.offers(a).length, 3); // 끝난 작업은 다시 보내지 않는다.
});

test('다시 붙으면: 맡고 있던 작업(running)을 resume으로 다시 보내고, accept는 다시 와도 그대로다', () => {
  const s = setup();
  const a = s.worker('a');
  s.project([a]);
  const auth = s.connect(a);
  const job = s.start();
  s.connect(a); // 받기 전에 다시 붙으면 처음 그대로 다시 보낸다.
  assert.equal(
    s
      .offers(a)
      .map((o) => o.resume)
      .join(),
    'false,false',
  );
  s.jobs.accept(auth, job.id);
  s.connect(a);
  assert.equal(
    s
      .offers(a)
      .map((o) => `${o.resume}:${o.attempt}`)
      .join(),
    'false:1,false:1,true:1',
  );
  assert.deepEqual(s.jobs.accept(auth, job.id), { ok: true });
  assert.equal(s.jobs.attempts(1, job.id).length, 1);
});

test('결과: done·failed는 맡긴 봇의 대화에 결과를 남기고 메시지를 담은 job 이벤트를 보낸다', async () => {
  const s = setup();
  const a = s.worker('a');
  s.project([a]);
  const auth = s.connect(a);
  const done = s.start('고치기');
  s.jobs.accept(auth, done.id);
  s.jobs.done(auth, done.id, {
    summary: '오타 3개를 고쳤어요.',
    prUrl: 'https://github.com/example/app/pull/7',
  });
  const [[userId, job, text]] = s.reports as [[number, Job, string]];
  assert.deepEqual(
    [userId, job.botId, job.status, job.prUrl],
    [1, 'developer', 'done', 'https://github.com/example/app/pull/7'],
  );
  assert.equal(
    text,
    `작업 #${done.id} "고치기"을(를) 끝냈어요.\n오타 3개를 고쳤어요.\nPR: https://github.com/example/app/pull/7`,
  );
  // 상태는 결과 메시지를 기다리지 않고 바로 알린다(봇이 승인을 기다리는 중이어도 앱 화면이 바뀐다).
  const now = s.events.at(-1)?.[2];
  assert.deepEqual([now?.status, now?.message], ['done', undefined]);
  await new Promise((r) => setImmediate(r));
  const last = s.events.at(-1)?.[2];
  assert.deepEqual([last?.status, (last?.message as { text: string } | undefined)?.text], ['done', text]);
  fails(() => s.jobs.done(auth, done.id, { summary: '또' }), 'job_moved');

  const failed = s.start('깨진 것');
  s.jobs.fail(auth, failed.id, { reason: '저장소를 받지 못했어요.' });
  assert.equal(s.reports[1]?.[2], `작업 #${failed.id} "깨진 것"이(가) 실패했어요: 저장소를 받지 못했어요.`);
  assert.equal(s.jobs.get(1, failed.id)?.error, '저장소를 받지 못했어요.');
});

test('마지막으로 올린 커밋은 실패해도 남기고, 마지막 보고에 sha가 없으면 직전 값을 유지한다', () => {
  const s = setup();
  const a = s.worker('a');
  s.project([a]);
  const auth = s.connect(a);
  const first = s.start();
  s.jobs.accept(auth, first.id);
  s.jobs.fail(auth, first.id, { reason: '실패', sha: 'abc0001' });
  assert.equal(s.jobs.get(1, first.id)?.sha, 'abc0001');
  const second = s.start();
  s.jobs.accept(auth, second.id);
  s.jobs.progress(auth, second.id, { sha: 'abc0002' });
  s.jobs.done(auth, second.id, { summary: '완료' });
  assert.equal(s.jobs.get(1, second.id)?.sha, 'abc0002');
});

test('취소: 맡은 작업자에게 job_cancel을 보내고 cancelled. 결과 보고는 없고, 다시 취소하면 409', () => {
  const s = setup();
  const a = s.worker('a');
  s.project([a]);
  const auth = s.connect(a);
  const job = s.start();
  const next = s.start('다음');
  s.jobs.accept(auth, job.id);
  assert.equal(s.jobs.cancel(1, job.id).status, 'cancelled');
  const cancels = s.sent.get(a)?.filter(([e]) => e === 'job_cancel');
  assert.deepEqual(cancels, [['job_cancel', { id: job.id }]]);
  assert.equal(s.reports.length, 0);
  fails(() => s.jobs.progress(auth, job.id, {}), 'job_moved');
  fails(() => s.jobs.cancel(1, job.id), 'job_closed');
  // 비워진 작업자는 기다리던 작업을 받는다. 대기 중인 작업도 취소할 수 있다.
  assert.equal(s.jobs.get(1, next.id)?.workerId, a);
  assert.equal(s.jobs.cancel(1, next.id).status, 'cancelled');
  fails(() => s.jobs.cancel(2, next.id), 'not_found');
});

test('격리: 남의 작업은 없는 것처럼(404), 같은 회원의 다른 작업자는 409. 남의 프로젝트로는 만들 수 없다', () => {
  const s = setup();
  const a = s.worker('a');
  const other = s.worker('other');
  const theirs = s.worker('theirs', 2);
  s.project([a]);
  s.connect(a);
  const job = s.start();
  fails(() => s.jobs.accept({ id: theirs, userId: 2 }, job.id), 'not_found');
  fails(() => s.jobs.accept({ id: other, userId: 1 }, job.id), 'job_moved');
  assert.equal(s.jobs.get(2, job.id), undefined);
  assert.deepEqual(s.jobs.list(2), []);
  assert.deepEqual(s.jobs.attempts(2, job.id), []);
  fails(
    () => s.jobs.create(2, 'developer', { project: 'app', title: 't', instruction: 'i' }),
    'unknown_project',
  );
});

test('입력 검사: 프로젝트·컴퓨터 없음, 길이, 끝나지 않은 작업 상한, 진행·끝 본문', () => {
  const s = setup();
  const a = s.worker('a');
  const p = s.project([a]);
  s.project([], 'empty');
  const ok = { project: 'APP', title: '제목', instruction: '지시' };
  assert.equal(s.jobs.prepare(1, ok).project.id, p); // 이름은 대소문자를 가리지 않고, id로도 찾는다.
  assert.equal(s.jobs.prepare(1, { ...ok, project: p }).project.name, 'app');
  for (const [bad, want] of [
    [{ ...ok, project: '없음' }, 'unknown_project'],
    [{ ...ok, project: 'empty' }, 'no_workers'],
    [{ ...ok, title: ' ' }, 'bad_field'],
    [{ ...ok, title: 'x'.repeat(81) }, 'bad_field'],
    [{ ...ok, instruction: 'x'.repeat(8001) }, 'bad_field'],
    [null, 'bad_body'],
  ] as const)
    fails(() => s.jobs.prepare(1, bad), want);
  for (let i = 0; i < MAX_ACTIVE_JOBS; i++) s.start(`t${i}`);
  fails(() => s.start('하나 더'), 'job_limit');
  const auth = s.connect(a);
  const [job] = s.jobs.list(1).slice(-1) as [Job];
  s.jobs.accept(auth, job.id);
  fails(() => s.jobs.progress(auth, job.id, { sha: 'zz' }), 'bad_sha');
  fails(() => s.jobs.done(auth, job.id, { summary: '완료', sha: 'zz' }), 'bad_sha');
  fails(() => s.jobs.fail(auth, job.id, { reason: '실패', sha: 1 }), 'bad_sha');
  fails(() => s.jobs.progress(auth, job.id, { note: 'x'.repeat(501) }), 'bad_field');
  fails(() => s.jobs.done(auth, job.id, { summary: '' }), 'bad_field');
  fails(() => s.jobs.done(auth, job.id, { summary: 's', prUrl: 'http://x' }), 'bad_pr_url');
  fails(() => s.jobs.fail(auth, job.id, {}), 'bad_field');
  assert.equal(s.jobs.get(1, job.id)?.status, 'running');
});

// --- 봇 도구

function policy(jobs: Jobs, grants: ToolGrant[], botId = 'developer', readOnly = false, gate = true) {
  const calls: GateCall[] = [];
  const p = new ToolPolicy({
    grants,
    cwd: '/tmp',
    gate: gate
      ? async (call) => {
          calls.push(call);
          return { behavior: 'allow' };
        }
      : undefined,
    toolKits: [jobToolKit({ jobs, userId: 1, botId, readOnly })],
  });
  return { p, calls };
}

test('도구 단계: 개발자 봇은 기본으로 받는다. 맡기기는 always로 적어도 승인(ask)이고, 승인 카드에 프로젝트·저장소·지시가 보인다', async () => {
  const s = setup();
  s.project([s.worker('a')]);
  const { p, calls } = policy(s.jobs, [{ name: JOB_TOOLS.start, level: 'always' }]);
  assert.deepEqual(p.toolsOf().sort(), Object.values(JOB_TOOLS).sort());
  assert.equal((await p.decide(JOB_TOOLS.list, {}, undefined, 't0')).behavior, 'allow');
  const input = { project: 'app', title: '오타', instruction: 'README 오타를 고친다', botId: 'researcher' };
  const d = await p.decide(JOB_TOOLS.start, input, undefined, 't1');
  assert.equal(d.behavior, 'allow');
  const card = {
    project: 'app',
    projectId: 1,
    repo: REPO,
    title: '오타',
    instruction: input.instruction,
    botId: 'developer',
  };
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level, c.input]),
    [[JOB_TOOLS.start, 'ask', card]],
  );
  assert.match(calls[0]?.note ?? '', /작업 맡기기/);
  // 맡길 수 없는 입력은 승인을 묻기 전에 거절한다. 승인을 물을 곳이 없으면 거절한다.
  assert.equal(
    (await p.decide(JOB_TOOLS.start, { ...input, project: '없음' }, undefined, 't2')).behavior,
    'deny',
  );
  assert.equal(calls.length, 1);
  const noGate = policy(s.jobs, [], 'developer', false, false);
  assert.equal((await noGate.p.decide(JOB_TOOLS.start, input, undefined, 't3')).behavior, 'deny');
  assert.deepEqual(s.jobs.list(1), []); // 정책 판단만으로는 작업이 생기지 않는다.
});

test('도구 단계: 다른 봇은 설정에 적어야 받고, 예약 실행(readOnly)에서는 맡기기를 거절한다', async () => {
  const s = setup();
  s.project([s.worker('a')]);
  const input = { project: 'app', title: '오타', instruction: '고친다' };
  const plain = policy(s.jobs, [], 'researcher');
  assert.deepEqual(plain.p.toolsOf(), []);
  assert.equal((await plain.p.decide(JOB_TOOLS.start, input, undefined, 't')).behavior, 'deny');
  const granted = policy(s.jobs, [{ name: JOB_TOOLS.list, level: 'always' }], 'researcher');
  assert.deepEqual(granted.p.toolsOf(), [JOB_TOOLS.list]);
  const routine = policy(s.jobs, [], 'developer', true);
  assert.ok(!routine.p.toolsOf().includes(JOB_TOOLS.start));
  assert.equal((await routine.p.decide(JOB_TOOLS.start, input, undefined, 't')).behavior, 'deny');
  assert.equal(routine.calls.length, 0);
  // 봇 설정에도 하한보다 느슨하게 적을 수 없다.
  const bots = new BotRegistry(s.db, 1);
  assert.throws(
    () => bots.update('researcher', { tools: [{ name: JOB_TOOLS.start, level: 'review' }] }),
    /ask보다 느슨하게/,
  );
  assert.ok(bots.update('researcher', { tools: [{ name: JOB_TOOLS.start, level: 'ask' }] }));
});

test('도구 실행: 승인 뒤 job_start가 작업을 만들고, job_list·job_status가 프로젝트와 상태를 보여 준다', async () => {
  const s = setup();
  const a = s.worker('a');
  s.project([a]);
  s.connect(a);
  const ctx = { jobs: s.jobs, userId: 1, botId: 'developer', readOnly: false };
  const map = new Map(jobTools(ctx).map((t) => [t.name, t.handler]));
  type Handler = ReturnType<typeof jobTools>[number]['handler'];
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await (map.get(name) as Handler)(args as never, {});
    return { text: (r.content[0] as { text: string }).text, isError: r.isError };
  };
  // 승인 카드와 같은 입력(검사가 프로젝트 id·저장소 주소를 붙인다)으로 부른다.
  const checked = (input: Record<string, unknown>) =>
    (checkJobCall(JOB_TOOLS.start, input, 'developer', ctx) as { input: Record<string, unknown> }).input;
  assert.equal((await call('job_start', { project: 'app', title: 't', instruction: 'i' })).isError, true);
  const started = await call('job_start', checked({ project: 'app', title: '오타', instruction: '고친다' }));
  assert.match(started.text, /^작업 #1을\(를\) 맡겼어요\(컴퓨터에 보냈어요\)\. 브랜치: agent\/job-1$/);
  assert.equal(s.jobs.get(1, 1)?.botId, 'developer');
  assert.equal(
    (await call('job_list', {})).text,
    '프로젝트:\n- app (컴퓨터 1대, 지금 받을 수 있는 0대)\n최근 작업:\n- #1 [대기] 오타',
  );
  assert.match(
    (await call('job_status', { id: 1 })).text,
    /^#1 \[대기\] 오타\n브랜치: agent\/job-1 · 이어받기 0번$/,
  );
  assert.equal((await call('job_status', { id: 9 })).isError, true);
  // 승인한 뒤 저장소 주소가 바뀌면 그 승인으로 만들지 않는다.
  const db = s.db;
  const approved = checked({ project: 'app', title: '둘째', instruction: '고친다' });
  db.prepare('UPDATE projects SET repo = ? WHERE id = 1').run('https://github.com/example/other.git');
  const moved = await call('job_start', approved);
  assert.deepEqual(
    [moved.isError, moved.text],
    [true, '승인한 뒤 프로젝트의 저장소 주소가 바뀌었어요. 바뀐 주소로 다시 맡겨 주세요.'],
  );
  assert.equal(s.jobs.list(1).length, 1);
});

test('프로젝트: 끝나지 않은 작업이 있으면 저장소 주소를 바꾸지 않는다(이름·규칙은 바꾼다). 끝나면 바꾼다', () => {
  const s = setup();
  const a = s.worker('a');
  const id = s.project([a]);
  const auth = s.connect(a);
  const job = s.start();
  const store = new ProjectStore(s.db, 1);
  fails(() => store.update(id, { repo: 'https://github.com/example/other.git' }), 'project_busy');
  assert.equal(store.update(id, { rules: 'pnpm lint' }).rules, 'pnpm lint');
  s.jobs.accept(auth, job.id);
  s.jobs.done(auth, job.id, { summary: '끝' });
  assert.equal(
    store.update(id, { repo: 'https://github.com/example/other.git' }).repo,
    'https://github.com/example/other.git',
  );
});

// --- HTTP

test('HTTP: 스트림으로 job을 받고 accept·progress·done, 결과는 개발자 봇 대화와 이벤트 채널에 남는다. 남의 작업·토큰은 거절', async () => {
  const a = createApp(
    { ...loadConfig({ SIGNUP_CODE: 'signup-code-123456' }), dataDir: ':memory:' },
    openDb(':memory:'),
    new FakeRunner(),
    { pingMs: 50 },
  );
  await new Promise<void>((resolve) => a.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const signup = async (email: string) => {
    const body = { email, password: 'password-1', signupCode: 'signup-code-123456' };
    const r = await call('POST', '/v1/auth/signup', {}, body);
    return { authorization: `Bearer ${((await r.json()) as { token: string }).token}` };
  };
  try {
    const me = await signup('me@example.invalid');
    const you = await signup('you@example.invalid');
    const reg = (await (await call('POST', '/v1/workers', me, { name: 'mini' })).json()) as {
      worker: { id: number };
      token: string;
    };
    const wk = { authorization: `Bearer ${reg.token}` };
    await call('POST', '/v1/projects', me, { name: 'app', repo: REPO, workerIds: [reg.worker.id] });
    const user = a.accounts.authenticate(me.authorization);
    assert.ok(user);
    const job = a.jobs.create(user.id, 'developer', { project: 'app', title: '오타', instruction: '고친다' });

    const live = await call('GET', '/v1/events', me);
    const liveRead = readSse(live, (raw) => raw.includes('"status":"done"'));
    const stream = await call('GET', '/v1/worker/stream', wk);
    const raw = await readSse(stream, (r) => r.includes('event: job\n'));
    assert.ok(raw.indexOf('event: hello') < raw.indexOf('event: job'));
    assert.match(raw, new RegExp(`"id":${job.id},"repo":\\{"name":"app","url":"${REPO}","rules":""\\}`));

    const path = `/v1/worker/jobs/${job.id}`;
    assert.equal((await call('POST', `${path}/accept`, me)).status, 401);
    assert.equal((await call('POST', `${path}/accept`, wk, { attempt: 2 })).status, 409);
    assert.equal((await call('POST', `${path}/accept`, wk)).status, 200);
    assert.equal((await call('POST', `${path}/progress`, wk, { sha: 'abcdef1' })).status, 200);
    assert.equal((await call('POST', `${path}/progress`, wk, { sha: 1 })).status, 400);
    assert.equal((await call('POST', `/v1/worker/jobs/999/accept`, wk)).status, 404);
    assert.equal((await call('GET', `/v1/jobs/${job.id}`, you)).status, 404);
    assert.equal((await call('POST', `/v1/jobs/${job.id}/cancel`, you)).status, 404);
    const final = { attempt: 1, summary: '고쳤어요', sha: 'abcdef2' };
    assert.equal((await call('POST', `${path}/done`, wk, final)).status, 200);
    assert.equal((await call('POST', `${path}/done`, wk, { summary: '또' })).status, 409);
    assert.equal((await call('POST', `/v1/jobs/${job.id}/cancel`, me)).status, 409);

    const detail = (await (await call('GET', `/v1/jobs/${job.id}`, me)).json()) as {
      job: Job;
      attempts: { endReason: string }[];
    };
    assert.deepEqual(
      [detail.job.status, detail.job.sha, detail.attempts.map((x) => x.endReason)],
      ['done', 'abcdef2', ['done']],
    );
    const list = (await (await call('GET', '/v1/jobs?limit=1', me)).json()) as { jobs: Job[] };
    assert.deepEqual(
      list.jobs.map((j) => j.id),
      [job.id],
    );
    const msgs = (await (await call('GET', '/v1/bots/developer/messages', me)).json()) as {
      messages: { text: string; source: string }[];
    };
    assert.deepEqual(msgs.messages.at(-1), {
      ...msgs.messages.at(-1),
      text: `작업 #${job.id} "오타"을(를) 끝냈어요.\n고쳤어요`,
      source: 'job',
    });
    assert.match(await liveRead, /event: job\ndata: .*"status":"done".*"message":\{/);
  } finally {
    a.closeEvents();
    a.server.close();
    a.server.closeAllConnections();
  }
});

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
