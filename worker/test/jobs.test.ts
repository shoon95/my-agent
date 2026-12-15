import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentResult, AgentRun } from '../src/agent.ts';
import { JobRunner, parseOffer, REPORT_RETRY_MS } from '../src/jobs.ts';
import { checkBranch, checkRepoUrl, type Offer } from '../src/workspace.ts';
import { FakeClock, flush } from './fakes.ts';

const offer = (id = 1, extra: Partial<Offer> = {}): Offer => ({
  id,
  repo: { name: 'app', url: 'file:///repos/app.git', rules: '테스트를 돌린다.' },
  branch: `agent/job-${id}`,
  title: 'README 오타',
  instruction: 'README의 오타를 고친다.',
  resume: false,
  attempt: 1,
  ...extra,
});
const job = (o: Offer) => JSON.stringify(o);
const settle = () => flush(40);

/** 가짜 git 작업 폴더. changed가 true면 다음 commit이 새 커밋을 만든다. */
class FakeWorkspace {
  calls: string[] = [];
  changed = false;
  prUrl: string | undefined;
  pushFails = false;
  private n = 0;
  prepare = async (o: Offer) => {
    checkRepoUrl(o.repo.url);
    checkBranch(o.branch, o.id);
    this.calls.push(`prepare ${o.id}`);
    return { dir: `/w/jobs/${o.id}`, note: '기본 브랜치에서 새로 시작해요.', fresh: !o.resume };
  };
  commit = async (_dir: string, message: string) => {
    if (!this.changed) return false;
    this.changed = false;
    this.n += 1;
    this.calls.push(`commit ${message}`);
    return true;
  };
  head = async () => `abc000${this.n}`;
  push = async (_dir: string, branch: string) => {
    if (this.pushFails) throw Object.assign(new Error('push 실패'), { stderr: 'rejected' });
    this.calls.push(`push ${branch} abc000${this.n}`);
  };
  openPr = async () => this.prUrl;
  remove = async (dir: string) => {
    this.calls.push(`remove ${dir}`);
  };
  keep = async (dir: string) => {
    this.calls.push(`keep ${dir}`);
    return `/w/kept/${dir.split('/').at(-1)}-t`;
  };
}

/** 가짜 Claude. finish로 끝내고, 멈추면(abort) 실패로 끝난다. */
class FakeAgent {
  runs: AgentRun[] = [];
  private end: ((r: AgentResult) => void) | undefined;
  run = (r: AgentRun) => {
    this.runs.push(r);
    const { promise, resolve } = Promise.withResolvers<AgentResult>();
    this.end = resolve;
    r.signal.addEventListener('abort', () => resolve({ ok: false, error: '멈춤' }));
    return promise;
  };
  finish(r: AgentResult) {
    this.end?.(r);
  }
}

/** hold를 주면 sha가 담긴(holdStart면 시작 알림) progress 응답을 그 Promise가 풀릴 때까지 붙잡는다(느린 서버). */
function setup(
  status: Record<string, number> = {},
  hold?: Promise<void>,
  holdStart = false,
  /** 있으면 hold로 붙잡을 요청을 이것으로 고른다. */
  holdWhen?: (path: string, body: Record<string, unknown>) => boolean,
) {
  const clock = new FakeClock();
  const calls: { path: string; body: Record<string, unknown>; at: number }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = JSON.parse(String(init?.body));
    calls.push({ path, body, at: clock.now });
    const start = String(body.note ?? '').startsWith('시작');
    const held = holdWhen
      ? holdWhen(path, body)
      : path.endsWith('/progress') && (holdStart ? start : body.sha);
    if (hold && held) await hold;
    const s = status[path.split('/').at(-1) as string] ?? 200;
    return Response.json(s === 200 ? { ok: true } : { code: 'job_moved' }, { status: s });
  }) as typeof globalThis.fetch;
  const ws = new FakeWorkspace();
  const agent = new FakeAgent();
  const resyncs: number[] = [];
  const logs: string[] = [];
  const runner = new JobRunner({
    url: 'http://brain.test',
    token: 'wk_test',
    fetch,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    log: (l) => logs.push(l),
    workspace: ws,
    agent: agent.run,
    model: 'opus',
    pushMs: 30_000,
    limitMs: 600_000,
    resync: () => void resyncs.push(clock.now),
  });
  const sent = (action: string) =>
    calls.filter((c) => c.path.endsWith(`/${action}`)).map((c) => [c.path.split('/')[4], c.body]);
  return { clock, calls, ws, agent, runner, logs, sent, status, resyncs };
}

test('작업을 받으면 바로 accept하고, 같은 작업이 다시 와도 한 번만, 다른 작업은 하던 작업이 끝날 때까지 받지 않는다', async () => {
  const { runner, agent, ws, sent, calls } = setup();
  runner.onEvent('job', job(offer(1)));
  assert.equal(calls[0].path, '/v1/worker/jobs/1/accept');
  await settle();
  assert.deepEqual(ws.calls, ['prepare 1']);
  assert.equal(agent.runs.length, 1);
  assert.equal(agent.runs[0].dir, '/w/jobs/1');
  assert.equal(agent.runs[0].model, 'opus');
  assert.deepEqual(sent('progress'), [
    ['1', { attempt: 1, note: '시작했어요. 기본 브랜치에서 새로 시작해요.' }],
  ]);
  runner.onEvent('job', job(offer(1, { resume: true })));
  runner.onEvent('job', job(offer(2)));
  await settle();
  assert.deepEqual(sent('accept'), [
    ['1', { attempt: 1 }],
    ['1', { attempt: 1 }],
  ]);
  assert.deepEqual(ws.calls, ['prepare 1']);
  assert.equal(agent.runs.length, 1);
  assert.equal(runner.busy, 1);
  // 하던 작업을 마무리하면 맡아 둔 다음 작업을 받는다.
  agent.finish({ ok: true, text: '고쳤어요.' });
  await settle();
  await settle();
  assert.equal(runner.busy, 2);
  assert.deepEqual(sent('accept').at(-1), ['2', { attempt: 1 }]);
  assert.ok(ws.calls.includes('prepare 2'));
});

test('같은 작업이 새 시도로 돌아오면 이전 실행을 멈추고 정리한 뒤 새 브랜치 상태에서 이어받는다', async () => {
  const { runner, ws, agent, sent } = setup();
  runner.onEvent('job', job(offer()));
  await settle();
  const next = job(offer(1, { attempt: 3, resume: true }));
  runner.onEvent('job', next);
  runner.onEvent('job', job(offer(1, { attempt: 2 }))); // 늦게 온 배정이 대기 중인 시도를 덮지 않는다.
  await settle();
  assert.equal(agent.runs[0].signal.aborted, true);
  assert.deepEqual(ws.calls, ['prepare 1', 'remove /w/jobs/1', 'prepare 1']);
  assert.deepEqual(
    agent.runs.map((r) => r.offer.attempt),
    [1, 3],
  );
  assert.deepEqual([...sent('done'), ...sent('fail')], []);
  runner.onEvent('job', job(offer()));
  runner.onEvent('job', next); // 같은 시도로 다시 붙으면 받기만 다시 보낸다.
  await settle();
  assert.equal(agent.runs.length, 2);
  assert.deepEqual(sent('accept'), [
    ['1', { attempt: 1 }],
    ['1', { attempt: 3 }],
    ['1', { attempt: 3 }],
  ]);
  ws.changed = true;
  agent.finish({ ok: true, text: '새 결과' });
  await settle();
  assert.deepEqual(sent('progress').at(-1), ['1', { attempt: 3 }]);
  assert.deepEqual(sent('done'), [['1', { attempt: 3, summary: '새 결과', sha: 'abc0001' }]]);
});

test('마지막 push 확인 중에 새 시도가 오면 이전 시도는 올리지 않고 새 시도만 받는다', async () => {
  const check = Promise.withResolvers<void>();
  const { runner, ws, agent, sent } = setup(
    {},
    check.promise,
    false,
    (path, body) => path.endsWith('/progress') && !body.note && !body.sha,
  );
  runner.onEvent('job', job(offer()));
  await settle();
  ws.changed = true;
  agent.finish({ ok: true, text: '이전 결과' });
  await settle();
  runner.onEvent('job', job(offer(1, { attempt: 3, resume: true })));
  check.resolve();
  await settle();
  assert.ok(!ws.calls.some((c) => c.startsWith('push')));
  assert.deepEqual([...sent('done'), ...sent('fail')], []);
  assert.deepEqual(
    agent.runs.map((r) => r.offer.attempt),
    [1, 3],
  );
});

test('이어받아 그대로 마쳐도 PR 전에 시도를 확인하고, 넘어갔으면 PR과 결과를 남기지 않는다', async (t) => {
  const { runner, ws, agent, status, sent } = setup();
  const openPr = t.mock.method(ws, 'openPr');
  runner.onEvent('job', job(offer(1, { attempt: 2, resume: true })));
  await settle();
  status.progress = 409;
  agent.finish({ ok: true, text: '이전 결과' });
  await settle();
  assert.deepEqual(sent('progress').at(-1), ['1', { attempt: 2 }]);
  assert.equal(openPr.mock.callCount(), 0);
  assert.deepEqual([...sent('done'), ...sent('fail')], []);
});

for (const action of ['done', 'fail']) {
  test(`이어받아 수정 없이 끝내면 원격 커밋을 ${action}에 담는다`, async () => {
    const { runner, agent, calls } = setup();
    runner.onEvent('job', job(offer(1, { attempt: 2, resume: true })));
    await settle();
    agent.finish(action === 'done' ? { ok: true, text: '완료' } : { ok: false, error: '오류' });
    await settle();
    assert.equal(calls.find((c) => c.path.endsWith(`/${action}`))?.body.sha, 'abc0000');
  });
}

test('임시 커밋을 올린 뒤 새 커밋으로 마치면 마지막 sha가 done에 담긴다', async () => {
  const { runner, ws, clock, agent, sent } = setup();
  runner.onEvent('job', job(offer()));
  await settle();
  ws.changed = true;
  await clock.advance(30_000);
  ws.changed = true;
  agent.finish({ ok: true, text: '완료' });
  await settle();
  assert.deepEqual(sent('done'), [['1', { attempt: 1, summary: '완료', sha: 'abc0002' }]]);
});

test('주기마다 바뀐 것이 있으면 임시 커밋을 push하고 sha를 progress로 알린다', async () => {
  const { runner, ws, clock, sent } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  await clock.advance(30_000);
  assert.deepEqual(ws.calls, ['prepare 1', 'commit wip: 작업 #1 진행 중 (자동)', 'push agent/job-1 abc0001']);
  assert.deepEqual(sent('progress').slice(1), [
    ['1', { attempt: 1 }],
    ['1', { attempt: 1, note: '임시 커밋을 올렸어요.', sha: 'abc0001' }],
  ]);
  // 바뀐 것도 새 커밋도 없으면 다시 올리지 않는다.
  await clock.advance(30_000);
  assert.equal(ws.calls.filter((c) => c.startsWith('push')).length, 1);
  assert.equal(sent('progress').length, 3);
});

test('주기 push의 진행 알림을 기다리는 사이 작업이 끝나면 타이머를 새로 걸지 않는다', async () => {
  const slow = Promise.withResolvers<void>();
  const { runner, ws, clock, agent, sent } = setup({}, slow.promise);
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  await clock.advance(30_000);
  agent.finish({ ok: true, text: '고쳤어요.' });
  await settle();
  assert.equal(sent('done').length, 1);
  slow.resolve();
  await settle();
  assert.equal(clock.timers.size, 0, '끝난 작업의 주기 push 타이머가 남으면 안 된다');
  await clock.advance(120_000);
  assert.equal(ws.calls.filter((c) => c.startsWith('push')).length, 1);
});

test('끝나면 마지막 커밋·push 뒤 PR 주소와 요약으로 done을 보내고 폴더를 지운다', async () => {
  const { runner, ws, agent, sent } = setup();
  ws.prUrl = 'https://github.com/me/app/pull/7';
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  agent.finish({ ok: true, text: `  오타를 고쳤어요.${'가'.repeat(5000)}` });
  await settle();
  assert.deepEqual(ws.calls.slice(1), [
    'commit 작업 #1: README 오타',
    'push agent/job-1 abc0001',
    'remove /w/jobs/1',
  ]);
  const [[id, body]] = sent('done') as [string, { summary: string; prUrl: string; sha: string }][];
  assert.equal(id, '1');
  assert.equal(body.prUrl, 'https://github.com/me/app/pull/7');
  assert.equal(body.sha, 'abc0001');
  assert.equal([...body.summary].length, 4000);
  assert.ok(body.summary.startsWith('오타를 고쳤어요.'));
  assert.equal(runner.busy, undefined);
});

test('progress가 409(넘어감)면 Claude를 멈추고 push하지 않고 결과도 보내지 않는다', async () => {
  const { runner, ws, agent, clock, sent, status } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  status.progress = 409;
  ws.changed = true;
  await clock.advance(30_000);
  assert.equal(agent.runs[0].signal.aborted, true);
  assert.deepEqual(ws.calls, ['prepare 1', 'commit wip: 작업 #1 진행 중 (자동)', 'remove /w/jobs/1']);
  assert.deepEqual([...sent('done'), ...sent('fail')], []);
  assert.equal(runner.busy, undefined);
});

test('accept가 404면 저장소를 받지 않는다', async () => {
  const { runner, ws, agent } = setup({ accept: 404 });
  runner.onEvent('job', job(offer(1)));
  await settle();
  assert.deepEqual(ws.calls, []);
  assert.equal(agent.runs.length, 0);
  assert.equal(runner.busy, undefined);
});

test('job_cancel이면 멈추고 그때까지 변경을 올리지 않고 정리한다', async () => {
  const { runner, ws, agent, sent } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  runner.onEvent('job_cancel', JSON.stringify({ id: 2 }));
  assert.equal(agent.runs[0].signal.aborted, false);
  runner.onEvent('job_cancel', JSON.stringify({ id: 1 }));
  await settle();
  assert.equal(agent.runs[0].signal.aborted, true);
  assert.deepEqual(ws.calls, ['prepare 1', 'remove /w/jobs/1']);
  assert.deepEqual([...sent('done'), ...sent('fail')], []);
});

test('프로그램을 끄면 마지막 변경을 임시 커밋·push하고 진행으로만 알린다(다른 컴퓨터가 이어받게)', async () => {
  const { runner, ws, agent, sent } = setup();
  runner.onEvent('job', job(offer(1, { resume: true })));
  await settle();
  ws.changed = true;
  await runner.shutdown();
  assert.equal(agent.runs[0].signal.aborted, true);
  assert.deepEqual(ws.calls.slice(1), [
    'commit wip: 작업 #1 진행 중 (자동)',
    'push agent/job-1 abc0001',
    'remove /w/jobs/1',
  ]);
  assert.deepEqual(sent('progress').at(-1), [
    '1',
    { attempt: 1, note: '작업자를 꺼서 멈췄어요. 다른 컴퓨터가 이어받아요.', sha: 'abc0001' },
  ]);
  assert.deepEqual([...sent('done'), ...sent('fail')], []);
  // 끄는 중에 온 작업은 받지 않는다.
  runner.onEvent('job', job(offer(2)));
  assert.equal(sent('accept').length, 1);
});

test('끄는 중 push가 실패하면 폴더를 남긴다', async () => {
  const { runner, ws, logs } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  ws.pushFails = true;
  await runner.shutdown();
  assert.ok(!ws.calls.includes('remove /w/jobs/1'));
  // 같은 작업을 다시 받으면 준비가 jobs/<id>를 지우므로 따로 옮긴다.
  assert.ok(ws.calls.includes('keep /w/jobs/1'));
  assert.ok(logs.some((l) => l.includes('/w/kept/1-t에 남겨 둬요')));
});

test('Claude가 실패하면 진행분을 올리고 fail로 이유를 알린다', async () => {
  const { runner, ws, agent, sent } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  agent.finish({ ok: false, error: 'Claude 실행이 끝나지 못했어요(error_max_turns).' });
  await settle();
  assert.deepEqual(sent('fail'), [
    [
      '1',
      {
        attempt: 1,
        sha: 'abc0001',
        reason: 'Claude 실행이 끝나지 못했어요(error_max_turns). 진행분은 agent/job-1 브랜치에 올렸어요.',
      },
    ],
  ]);
});

test('시간 상한을 넘기면 멈추고 fail로 알린다', async () => {
  const { runner, clock, agent, sent } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  await clock.advance(600_000);
  assert.equal(agent.runs[0].signal.aborted, true);
  assert.match(
    String((sent('fail')[0][1] as { reason: string }).reason),
    /^시간 상한\(10분\)을 넘겨 멈췄어요\./,
  );
});

test('저장소 주소나 브랜치가 규칙에 맞지 않으면 git을 부르지 않고 fail로 알린다', async () => {
  for (const bad of [
    offer(1, { branch: 'main' }),
    offer(1, { branch: 'agent/job-2' }),
    offer(1, { repo: { name: 'x', url: '--upload-pack=touch /tmp/x', rules: '' } }),
  ]) {
    const { runner, ws, sent } = setup();
    runner.onEvent('job', job(bad));
    await settle();
    assert.deepEqual(ws.calls, []);
    assert.equal(sent('fail').length, 1);
  }
});

test('job 이벤트 모양이 틀리면 무시한다', () => {
  assert.equal(parseOffer('{"id":"1"}'), undefined);
  assert.equal(parseOffer('not json'), undefined);
  assert.equal(parseOffer(JSON.stringify({ ...offer(1), resume: 'yes' })), undefined);
  for (const attempt of [0, -1, 1.5, '3', null])
    assert.equal(parseOffer(JSON.stringify({ ...offer(), attempt })), undefined);
  assert.deepEqual(parseOffer(job(offer(3))), offer(3));
});

test('401(토큰 무효)도 넘어감처럼 멈추고, 끄는 중에도 push하지 않는다', async () => {
  const { runner, ws, agent, status } = setup();
  runner.onEvent('job', job(offer(1, { resume: true })));
  await settle();
  ws.changed = true;
  status.progress = 401;
  await runner.shutdown();
  assert.equal(agent.runs[0].signal.aborted, true);
  assert.ok(!ws.calls.some((c) => c.startsWith('push')), 'push하지 않는다');
});

test('push 전 확인을 못 하면(서버 오류·끊김) 두 번 묻고도 안 되면 올리지 않는다', async () => {
  const { runner, ws, clock, sent, status } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  status.progress = 503;
  await clock.advance(30_000);
  assert.ok(!ws.calls.some((c) => c.startsWith('push')));
  assert.deepEqual(sent('progress').slice(1), [
    ['1', { attempt: 1 }],
    ['1', { attempt: 1 }],
  ]);
  // 서버가 돌아오면 다음 주기에 올린다.
  status.progress = 200;
  await clock.advance(30_000);
  assert.ok(ws.calls.includes('push agent/job-1 abc0001'));
});

test('바뀐 파일이 없으면 빈 브랜치를 올리지 않고, PR 없이 done으로 알린다', async () => {
  const { runner, ws, clock, agent, sent } = setup();
  ws.prUrl = 'https://github.com/me/app/pull/1';
  runner.onEvent('job', job(offer(1)));
  await settle();
  await clock.advance(30_000);
  assert.ok(!ws.calls.some((c) => c.startsWith('push')), '첫 주기에 기본 브랜치 커밋을 올리지 않는다');
  assert.equal(sent('progress').length, 1, '임시 커밋 알림도 없다');
  agent.finish({ ok: true, text: '읽어 봤는데 고칠 것이 없어요.' });
  await settle();
  assert.ok(!ws.calls.some((c) => c.startsWith('push')));
  assert.deepEqual(sent('done'), [
    ['1', { attempt: 1, summary: '읽어 봤는데 고칠 것이 없어요.\n(바뀐 파일이 없어 PR은 만들지 않았어요.)' }],
  ]);
});

test('받는 사이 취소되면 저장소를 받지 않고, 시작을 알리는 사이 취소되면 Claude를 켜지 않는다', async () => {
  const a = setup();
  a.runner.onEvent('job', job(offer(1)));
  a.runner.onEvent('job_cancel', JSON.stringify({ id: 1 }));
  await settle();
  assert.deepEqual(a.ws.calls, []);
  assert.equal(a.agent.runs.length, 0);

  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const b = setup({}, gate, true);
  b.runner.onEvent('job', job(offer(1)));
  await settle();
  assert.deepEqual(b.ws.calls, ['prepare 1'], '시작 알림 응답을 기다리는 중');
  b.runner.onEvent('job_cancel', JSON.stringify({ id: 1 }));
  release();
  await settle();
  assert.equal(b.agent.runs.length, 0, 'Claude를 켜지 않는다');
  assert.ok(b.ws.calls.includes('remove /w/jobs/1'));
});

test('결과 보내기 재시도를 기다리는 중 끄면 바로 깨어나 더 보내지 않는다', async () => {
  const { runner, ws, agent, sent, status } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  status.done = 503;
  agent.finish({ ok: true, text: '고쳤어요.' });
  await settle();
  assert.equal(sent('done').length, 1);
  await runner.shutdown(); // 시계를 움직이지 않아도 끝나야 한다
  assert.equal(sent('done').length, 1);
});

test('마지막 저장의 확인이 서버 오류면 결과 보내기처럼 기다리며 다시 묻고, 서버가 돌아오면 올려 done으로 알린다', async () => {
  const { runner, ws, agent, clock, sent, status } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  status.progress = 503;
  agent.finish({ ok: true, text: '고쳤어요.' });
  await settle();
  assert.ok(!ws.calls.some((c) => c.startsWith('push')), '확인 전에는 올리지 않는다');
  assert.equal(sent('done').length + sent('fail').length, 0, '아직 결과를 보내지 않는다');
  status.progress = 200; // 서버가 재시작을 마쳤다
  await clock.advance(5_000);
  assert.ok(ws.calls.includes('push agent/job-1 abc0001'));
  assert.equal(sent('done').length, 1);
  assert.equal(sent('fail').length, 0);
});

test('마지막 저장의 확인이 끝내 안 되면 올리지 않고, push 실패가 아니라 확인하지 못했다고 fail로 알린다', async () => {
  const { runner, ws, agent, clock, sent, status } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  status.progress = 503;
  agent.finish({ ok: true, text: '고쳤어요.' });
  for (const ms of REPORT_RETRY_MS) await clock.advance(ms);
  await settle();
  assert.ok(!ws.calls.some((c) => c.startsWith('push')));
  assert.equal(sent('progress').slice(1).length, REPORT_RETRY_MS.length + 2);
  const reason = String((sent('fail')[0]?.[1] as { reason?: string })?.reason);
  assert.match(reason, /확인하지 못해 결과를 올리지 않았어요/);
  assert.ok(!reason.includes('push 실패'));
  assert.ok(!ws.calls.includes('remove /w/jobs/1'), '올리지 못한 결과가 있는 폴더는 남긴다');
});

test('done 결과 응답을 기다리는 사이 다음 작업이 오면 맡아 두었다가 정리 뒤 받는다', async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const { runner, agent, sent } = setup({}, hold, false, (path) => path.endsWith('/done'));
  runner.onEvent('job', job(offer(1)));
  await settle();
  agent.finish({ ok: true, text: '고쳤어요.' });
  await settle();
  assert.equal(sent('done').length, 1, 'done 응답을 기다리는 중');
  // done 응답이 늦는 사이 다음 배정이 온다.
  runner.onEvent('job', job(offer(2)));
  await settle();
  assert.deepEqual(
    sent('accept').map(([id]) => id),
    ['1'],
    '아직 받지 않는다',
  );
  release();
  await settle();
  await settle();
  assert.deepEqual(
    sent('accept').map(([id]) => id),
    ['1', '2'],
  );
  void hold;
});

test('받기 응답을 잃으면(서버 오류) 다시 보내고, 끝내 확인하지 못하면 스트림을 다시 맞춘다', async () => {
  const { runner, ws, clock, sent, status } = setup({ accept: 503 });
  runner.onEvent('job', job(offer(1)));
  await settle();
  assert.equal(sent('accept').length, 1);
  status.accept = 200; // 다음 시도에서 응답이 온다
  await clock.advance(REPORT_RETRY_MS[0]);
  assert.equal(sent('accept').length, 2);
  assert.ok(ws.calls.includes('prepare 1'), '다시 보낸 받기가 되면 시작한다');

  const b = setup({ accept: 503 });
  b.runner.onEvent('job', job(offer(1)));
  for (const ms of REPORT_RETRY_MS) await b.clock.advance(ms);
  await settle();
  assert.equal(b.sent('accept').length, REPORT_RETRY_MS.length + 1);
  assert.equal(b.resyncs.length, 1, '끝내 확인하지 못하면 다시 연결해 서버와 맞춘다');
  assert.equal(b.runner.busy, undefined);
  assert.deepEqual(b.ws.calls, []);
});

test('결과 보내기 재시도를 다 써도 결과를 들고 계속 보내고, 서버가 돌아오면 끝낸다', async () => {
  const { runner, ws, agent, clock, sent, status } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  status.done = 503;
  agent.finish({ ok: true, text: '고쳤어요.' });
  for (const ms of REPORT_RETRY_MS) await clock.advance(ms);
  const tried = sent('done').length;
  assert.equal(tried, REPORT_RETRY_MS.length + 1);
  assert.equal(runner.busy, 1, '결과를 잊지 않고 들고 있다');
  status.done = 200;
  await clock.advance(REPORT_RETRY_MS.at(-1) as number);
  await settle();
  assert.equal(sent('done').length, tried + 1);
  assert.equal(runner.busy, undefined);
});

test('push 전 확인 응답을 기다리는 사이 취소되면 확인이 성공이어도 올리지 않는다', async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const { runner, ws, agent, clock } = setup(
    {},
    hold,
    false,
    (path, body) => path.endsWith('/progress') && !body.note && !body.sha,
  );
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  void clock.advance(30_000); // 주기 push가 확인을 묻는다
  await settle();
  runner.onEvent('job_cancel', JSON.stringify({ id: 1 }));
  release();
  await settle();
  assert.ok(!ws.calls.some((c) => c.startsWith('push')), '취소를 안 뒤에는 올리지 않는다');
  void agent;
});

test('마지막 저장의 확인을 다시 묻는 중 끄면 fail을 보내지 않고 폴더를 남긴다(다른 컴퓨터가 이어받게)', async () => {
  const { runner, ws, agent, sent, status } = setup();
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  status.progress = 503;
  agent.finish({ ok: false, error: '테스트 실패' });
  await settle();
  await runner.shutdown();
  assert.equal(sent('fail').length, 0, '끄는 중에는 실패로 알리지 않는다');
  assert.ok(ws.calls.includes('keep /w/jobs/1'));
});

test('서버가 결과 본문을 받지 않으면(400) 같은 본문을 되풀이하지 않고 받을 수 있는 짧은 사유로 바꿔 보낸다. 공백뿐인 오류는 알 수 없는 이유로 보낸다', async () => {
  const { runner, agent, sent, status, clock } = setup({ fail: 400 });
  runner.onEvent('job', job(offer(1)));
  await settle();
  agent.finish({ ok: false, error: '   ' });
  await settle();
  const reasons = sent('fail').map(([, b]) => (b as { reason: string }).reason);
  assert.match(reasons[0] ?? '', /^알 수 없는 이유로 멈췄어요/);
  assert.match(reasons[1] ?? '', /서버가 받지 않았어요/);
  assert.equal(reasons.length, 2, '거절된 본문은 다시 보내지 않는다');
  // 짧은 결과도 거절되면 작업을 놓지 않고 간격을 두어 다시 보낸다. 서버가 받으면 놓는다.
  assert.equal(runner.busy, 1);
  status.fail = 200;
  await clock.advance(60_000);
  assert.equal(sent('fail').length, 3);
  assert.match(
    (sent('fail')[2]?.[1] as { reason?: string } | undefined)?.reason ?? '',
    /서버가 받지 않았어요/,
  );
  assert.equal(runner.busy, undefined, '서버가 받은 뒤에 작업을 놓아 다음 작업을 받을 수 있다');
});

test('재시도 묶음을 다 쓴 뒤 처음 거절(400)되어도 짧은 결과로 한 번 바꿔 보낸다', async () => {
  const { runner, agent, sent, status, clock } = setup({ fail: 503 });
  runner.onEvent('job', job(offer(1)));
  await settle();
  agent.finish({ ok: false, error: '테스트가 실패했어요' });
  await settle();
  for (const ms of [5_000, 15_000, 30_000, 60_000]) await clock.advance(ms);
  const first = sent('fail').length;
  assert.equal(first, 5);
  status.fail = 400;
  await clock.advance(60_000);
  const reasons = sent('fail').map(([, b]) => (b as { reason: string }).reason);
  assert.equal(reasons.length, first + 2);
  assert.match(reasons.at(-2) ?? '', /^테스트가 실패했어요/);
  assert.match(reasons.at(-1) ?? '', /서버가 받지 않았어요/);
  status.fail = 200;
  await clock.advance(60_000);
  assert.equal(runner.busy, undefined);
});

test('보관 폴더로 옮기지 못하면 그 자리에 그대로 두었다고 알린다', async () => {
  const { runner, ws, logs } = setup();
  ws.keep = async () => {
    throw new Error('ENOSPC');
  };
  runner.onEvent('job', job(offer(1)));
  await settle();
  ws.changed = true;
  ws.pushFails = true;
  await runner.shutdown();
  assert.ok(!ws.calls.includes('remove /w/jobs/1'));
  assert.ok(logs.some((l) => l.includes('/w/jobs/1에 그대로 남겨 둬요')));
});
