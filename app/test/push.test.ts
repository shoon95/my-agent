import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endServerSession } from '../src/features/auth/session.ts';
import { onceLogger, type PushDeps, registerPush, startPush } from '../src/features/push/register.ts';
import { createResponseOpener, type PushRoute, routeForPush } from '../src/features/push/route.ts';

test('승인 알림은 승인 화면의 그 승인으로, 답·실패 알림은 그 봇 대화로 연다', () => {
  assert.deepEqual(routeForPush({ type: 'approval', approvalId: 12, botId: 'assistant' }), {
    pathname: '/approvals',
    params: { id: '12' },
  });
  assert.deepEqual(routeForPush({ type: 'reply', botId: 'researcher', runId: 3 }), {
    pathname: '/bot/[id]',
    params: { id: 'researcher' },
  });
  assert.deepEqual(routeForPush({ type: 'error', botId: 'assistant', runId: 4 }), {
    pathname: '/bot/[id]',
    params: { id: 'assistant' },
  });
});

test('승인 id는 숫자나 숫자 문자열 모두 받고, 봇 id는 문자열만 받는다', () => {
  assert.deepEqual(routeForPush({ type: 'approval', approvalId: '7' }), { pathname: '/approvals', params: { id: '7' } });
  assert.equal(routeForPush({ type: 'approval', approvalId: 0 }), null);
  assert.equal(routeForPush({ type: 'approval', approvalId: -1 }), null);
  assert.equal(routeForPush({ type: 'approval', approvalId: 1.5 }), null);
  assert.equal(routeForPush({ type: 'approval', approvalId: '12abc' }), null);
  assert.equal(routeForPush({ type: 'approval', approvalId: '99999999999999999999' }), null);
  assert.equal(routeForPush({ type: 'reply', botId: 5 }), null);
  assert.equal(routeForPush({ type: 'reply', botId: '' }), null);
  assert.equal(routeForPush({ type: 'reply', botId: '../approvals' }), null);
});

test('로그인 요청 알림은 승인 화면의 그 로그인 카드로, 로그인 멈춤 알림은 그 봇 대화로 연다', () => {
  assert.deepEqual(routeForPush({ type: 'login_request', requestId: 5, botId: 'assistant' }), {
    pathname: '/approvals',
    params: { login: '5' },
  });
  assert.deepEqual(routeForPush({ type: 'login_request', requestId: '6' }), { pathname: '/approvals', params: { login: '6' } });
  assert.deepEqual(routeForPush({ type: 'login_blocked', loginId: 2, botId: 'researcher' }), {
    pathname: '/bot/[id]',
    params: { id: 'researcher' },
  });
  for (const bad of [0, -1, '5x', null]) assert.equal(routeForPush({ type: 'login_request', requestId: bad }), null);
  assert.equal(routeForPush({ type: 'login_blocked', loginId: 2, botId: '../x' }), null);
  assert.equal(routeForPush({ type: 'login_blocked', loginId: 2 }), null);
});

test('모르는 종류나 모양이 맞지 않는 data는 아무 화면도 열지 않는다', () => {
  for (const d of [null, undefined, 'approval', 3, [], {}, { type: 'unknown', botId: 'assistant' }, { type: 'approval' }])
    assert.equal(routeForPush(d), null);
});

test('같은 알림 눌림은 한 번만 열고, 로그인 전 눌림은 열지 않고 다시 열지도 않는다', () => {
  const opened: PushRoute[] = [];
  const open = createResponseOpener((r) => opened.push(r));
  const res = { id: 'n1', data: { type: 'reply', botId: 'assistant', runId: 1 } };
  assert.equal(open(res, true), true);
  assert.equal(open(res, true), false); // 마지막 눌림과 눌림 이벤트가 같은 알림을 함께 알려 줄 때
  assert.equal(open(null, true), false);
  const early = { id: 'n2', data: { type: 'approval', approvalId: 1 } };
  assert.equal(open(early, false), false);
  assert.equal(open(early, true), false); // 로그인 뒤에 예전 알림이 갑자기 열리지 않는다
  assert.equal(open({ id: 'n3', data: { type: 'nope' } }, true), false);
  assert.deepEqual(opened, [{ pathname: '/bot/[id]', params: { id: 'assistant' } }]);
});

type Calls = string[];

function fakeDeps(over: Partial<PushDeps> = {}, state = { granted: false, canAskAgain: true, asked: false, token: 'ExponentPushToken[a]' }) {
  const calls: Calls = [];
  const deps: PushDeps = {
    platform: 'android',
    projectId: 'proj',
    prepare: async () => void calls.push('prepare'),
    getPermission: async () => ({ granted: state.granted, canAskAgain: state.canAskAgain }),
    requestPermission: async () => {
      calls.push('request');
      return { granted: state.granted, canAskAgain: false };
    },
    askedBefore: async () => state.asked,
    markAsked: async () => {
      state.asked = true;
    },
    getPushToken: async () => state.token,
    putToken: async (s, t) => void calls.push(`put ${s} ${t}`),
    log: (m) => calls.push(`log ${m}`),
    ...over,
  };
  return { deps, calls, state };
}

const SIGNED_IN = { token: 's1', onboarded: true };

test('로그인 전이거나 온보딩 전이면 아무것도 하지 않는다', async () => {
  const { deps, calls } = fakeDeps();
  assert.equal(await registerPush({ token: null, onboarded: true }, deps), 'signed_out');
  assert.equal(await registerPush({ token: 's1', onboarded: false }, deps), 'signed_out');
  assert.deepEqual(calls, []);
});

test('웹이거나 EAS projectId가 없으면 권한을 묻지 않고 건너뛴다(projectId 없음은 안내 로그)', async () => {
  const web = fakeDeps({ platform: 'web' });
  assert.equal(await registerPush(SIGNED_IN, web.deps), 'unsupported');
  assert.deepEqual(web.calls, []);
  const none = fakeDeps({ projectId: undefined });
  assert.equal(await registerPush(SIGNED_IN, none.deps), 'no_project');
  assert.equal(none.calls.length, 1);
  assert.match(none.calls[0], /^log .*projectId/);
});

test('권한을 처음 한 번만 묻고, 거절하면 등록하지 않으며 다음에 다시 묻지 않는다', async () => {
  const { deps, calls } = fakeDeps();
  assert.equal(await registerPush(SIGNED_IN, deps), 'denied');
  assert.equal(await registerPush(SIGNED_IN, deps), 'denied');
  assert.deepEqual(calls, ['prepare', 'request', 'prepare']);
});

test('OS가 더 묻지 못하게 했으면(canAskAgain=false) 묻지 않는다', async () => {
  const { deps, calls } = fakeDeps({}, { granted: false, canAskAgain: false, asked: false, token: 't' });
  assert.equal(await registerPush(SIGNED_IN, deps), 'denied');
  assert.deepEqual(calls, ['prepare']);
});

test('권한을 허락하면 Expo 토큰을 세션 토큰과 함께 PUT 한다', async () => {
  const { deps, calls, state } = fakeDeps();
  state.granted = true;
  assert.equal(await registerPush(SIGNED_IN, deps), 'registered');
  assert.deepEqual(calls, ['prepare', 'put s1 ExponentPushToken[a]']);
});

test('토큰을 받거나 보내다 실패해도 던지지 않고 로그만 남긴다', async () => {
  const { deps, calls, state } = fakeDeps({
    getPushToken: async () => {
      throw new Error('no fcm');
    },
  });
  state.granted = true;
  assert.equal(await registerPush(SIGNED_IN, deps), 'failed');
  assert.match(calls.at(-1) ?? '', /^log .*no fcm/);
});

test('기기 토큰이 바뀌면 다시 PUT 하고, 멈춘 뒤에는 보내지 않는다', async () => {
  let fire: (() => void) | null = null;
  let unsubscribed = false;
  const { deps, calls, state } = fakeDeps();
  state.granted = true;
  const p = startPush(SIGNED_IN, {
    ...deps,
    onTokenChange: (cb) => {
      fire = cb;
      return () => {
        unsubscribed = true;
      };
    },
  });
  assert.equal(await p.done, 'registered');
  await Promise.resolve();
  state.token = 'ExponentPushToken[b]';
  fire!();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    calls.filter((c) => c.startsWith('put')),
    ['put s1 ExponentPushToken[a]', 'put s1 ExponentPushToken[b]'],
  );
  p.stop();
  await new Promise((r) => setImmediate(r));
  assert.equal(unsubscribed, true);
  state.token = 'ExponentPushToken[c]';
  fire!();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.filter((c) => c.startsWith('put')).length, 2);
});

test('기다리는 사이 멈추면 권한을 묻지도, 토큰을 받지도, 보내지도 않는다', async () => {
  let active = true;
  let asked = false;
  let tokenAsked = false;
  const { deps, calls } = fakeDeps({
    getPermission: async () => {
      active = false; // 권한을 확인하는 사이 로그아웃됐다
      return { granted: false, canAskAgain: true };
    },
    markAsked: async () => {
      asked = true;
    },
    getPushToken: async () => {
      tokenAsked = true;
      return 'ExponentPushToken[a]';
    },
  });
  assert.equal(await registerPush(SIGNED_IN, deps, () => active), 'stopped');
  assert.equal(asked, false);
  assert.equal(tokenAsked, false);
  assert.deepEqual(calls, ['prepare']);

  // 권한은 있었지만 토큰을 받는 사이 멈추면 서버에 보내지 않는다.
  let on = true;
  const later = fakeDeps({
    getPushToken: async () => {
      on = false;
      return 'ExponentPushToken[a]';
    },
  });
  later.state.granted = true;
  assert.equal(await registerPush(SIGNED_IN, later.deps, () => on), 'stopped');
  assert.equal(later.calls.filter((c) => c.startsWith('put')).length, 0);
});

test('로그아웃: 세션이 살아 있을 때 푸시 해제(DELETE) → 로그아웃 순서로 하고, 해제가 실패해도 다음 단계와 기기 정리는 한다', async () => {
  const calls: string[] = [];
  await endServerSession('s1', [
    async (t) => {
      calls.push(`delete ${t}`);
      throw new Error('offline');
    },
    async (t) => void calls.push(`logout ${t}`),
  ]);
  calls.push('clear');
  assert.deepEqual(calls, ['delete s1', 'logout s1', 'clear']);
  await endServerSession(null, [async () => void calls.push('never')]);
  assert.equal(calls.includes('never'), false);
});

test('같은 안내 로그는 한 번만 남긴다', () => {
  const out: string[] = [];
  const log = onceLogger((m) => out.push(m));
  log('a');
  log('a');
  log('b');
  assert.deepEqual(out, ['a', 'b']);
});

test('작업 결과 알림은 유효한 작업 번호로 상세 화면을 연다', () => {
  const routes: PushRoute[] = [];
  const open = createResponseOpener((r) => routes.push(r));
  assert.ok(open({ id: 'job', data: { type: 'job', jobId: 7, botId: 'developer' } }, true));
  assert.deepEqual(routes, [{ pathname: '/dev/jobs/[id]', params: { id: '7' } }]);
  for (const jobId of [undefined, 0, -1, '1/2', '9007199254740992']) assert.equal(routeForPush({ type: 'job', jobId }), null);
});
