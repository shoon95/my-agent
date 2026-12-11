import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { openDb } from '../src/infra/db.ts';
import { FakeRunner } from './fake-runner.ts';

type Row = [method: string, path: string, isPublic: boolean];

/** 서버가 여는 경로 전체. 경로를 더하거나 빼거나 공개 여부를 바꾸면 이 표도 함께 고친다. */
const EXPECTED: Row[] = [
  ['GET', '/health', true],
  ['GET', '/v1/status', false],
  ['POST', '/v1/auth/signup', true],
  ['POST', '/v1/auth/login', true],
  ['POST', '/v1/auth/logout', false],
  ['GET', '/v1/me', false],
  ['PUT', '/v1/push-token', false],
  ['DELETE', '/v1/push-token', false],
  ['GET', '/v1/settings', false],
  ['PATCH', '/v1/settings', false],
  ['POST', '/v1/chat', false],
  ['GET', '/v1/messages', false],
  ['POST', '/v1/bots/:id/chat', false],
  ['GET', '/v1/bots/:id/messages', false],
  ['GET', '/v1/events', false],
  ['GET', '/v1/runs', false],
  ['GET', '/v1/bots', false],
  ['POST', '/v1/bots', false],
  ['PATCH', '/v1/bots/:id', false],
  ['GET', '/v1/bot-options', false],
  ['POST', '/v1/bots/:id/clone', false],
  ['GET', '/v1/tasks', false],
  ['GET', '/v1/approvals', false],
  ['POST', '/v1/approvals/:id', false],
  ['GET', '/v1/routines', false],
  ['POST', '/v1/routines', false],
  ['PATCH', '/v1/routines/:id', false],
  ['DELETE', '/v1/routines/:id', false],
  ['GET', '/v1/routines/:id/runs', false],
  ['POST', '/v1/routines/:id/run', false],
  ['POST', '/v1/routines/:id/webhook/secret', false],
  ['GET', '/v1/routines/:id/webhook/deliveries', false],
  // 웹훅은 회원 로그인 없이 열고, 핸들러가 서명을 확인한다.
  ['POST', '/v1/hooks/:hookId', true],
  ['GET', '/v1/usage', false],
  ['GET', '/v1/admin/limits', false],
  ['PUT', '/v1/admin/users/:id/limit', false],
  ['DELETE', '/v1/admin/users/:id/limit', false],
  ['GET', '/v1/asks', false],
  ['POST', '/v1/asks/:id', false],
  ['GET', '/v1/memory', false],
  ['DELETE', '/v1/memory/:id', false],
  ['GET', '/v1/connections', false],
  ['POST', '/v1/connections', false],
  ['POST', '/v1/connections/google', false],
  ['POST', '/v1/connections/:id/refresh', false],
  ['PATCH', '/v1/connections/:id', false],
  ['DELETE', '/v1/connections/:id', false],
  ['GET', '/v1/logins/requests', false],
  ['POST', '/v1/logins/requests/:id', false],
  ['POST', '/v1/logins/requests/:id/deny', false],
  ['GET', '/v1/logins', false],
  ['GET', '/v1/logins/:id/requests', false],
  ['DELETE', '/v1/logins/:id', false],
  ['GET', '/v1/browser/handoffs', false],
  ['POST', '/v1/browser/handoffs/:id/start', false],
  ['POST', '/v1/browser/handoffs/:id/input', false],
  ['POST', '/v1/browser/handoffs/:id/done', false],
  ['POST', '/v1/browser/handoffs/:id/deny', false],
  ['GET', '/v1/browser/handoffs/:id/screen', false],
  ['POST', '/v1/connections/:id/oauth/start', false],
  ['POST', '/v1/connections/:id/oauth/finish', false],
  ['DELETE', '/v1/connections/:id/oauth', false],
  ['GET', '/v1/oauth/callback', true],
  ['PUT', '/v1/bots/:id/connections', false],
  ['GET', '/v1/rooms', false],
  ['POST', '/v1/rooms', false],
  ['PATCH', '/v1/rooms/:id', false],
  ['DELETE', '/v1/rooms/:id', false],
  ['GET', '/v1/rooms/:id/messages', false],
  ['POST', '/v1/rooms/:id/messages', false],
  ['GET', '/v1/skills', false],
  ['POST', '/v1/skills', false],
  ['GET', '/v1/skills/:id', false],
  ['PATCH', '/v1/skills/:id', false],
  ['DELETE', '/v1/skills/:id', false],
  ['GET', '/v1/workers', false],
  ['POST', '/v1/workers', false],
  ['PATCH', '/v1/workers/:id', false],
  ['DELETE', '/v1/workers/:id', false],
  ['POST', '/v1/workers/:id/token', false],
  // 작업자 경로는 회원 로그인 없이 열고, 핸들러가 작업자 토큰을 확인한다.
  ['GET', '/v1/worker/stream', true],
  ['POST', '/v1/worker/heartbeat', true],
  ['GET', '/v1/projects', false],
  ['POST', '/v1/projects', false],
  ['PATCH', '/v1/projects/:id', false],
  ['DELETE', '/v1/projects/:id', false],
  ['GET', '/v1/github', false],
  ['PUT', '/v1/github/token', false],
  ['DELETE', '/v1/github/token', false],
  ['POST', '/v1/bot-templates/pr-digest', false],
  ['GET', '/v1/jobs', false],
  ['GET', '/v1/jobs/:id', false],
  ['POST', '/v1/jobs/:id/cancel', false],
  ['POST', '/v1/worker/jobs/:id/accept', true],
  ['POST', '/v1/worker/jobs/:id/progress', true],
  ['POST', '/v1/worker/jobs/:id/done', true],
  ['POST', '/v1/worker/jobs/:id/fail', true],
];

const sorted = (rows: Row[]) => [...rows].sort((a, b) => (`${a[1]} ${a[0]}` < `${b[1]} ${b[0]}` ? -1 : 1));

function registered(): Row[] {
  const app = createApp(
    {
      signupCode: 'signup-code-123456',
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
  );
  return app.router.routes();
}

test('경로 표: 등록한 경로(메서드, 경로, 공개 여부)가 정확히 이 목록이다', () => {
  assert.deepEqual(sorted(registered()), sorted(EXPECTED));
});

test('경로 표: 한 요청에 맞는 경로가 둘일 수 없다(등록 순서가 매칭에 영향이 없다)', () => {
  const rows = registered();
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const [m1, p1] = rows[i] as Row;
      const [m2, p2] = rows[j] as Row;
      const a = p1.split('/');
      const b = p2.split('/');
      if (m1 !== m2 || a.length !== b.length) continue;
      // 같은 자리에 둘 다 고정 조각이고 서로 다르면 같은 요청에 함께 맞을 수 없다.
      const apart = a.some((s, k) => !s.startsWith(':') && !b[k]?.startsWith(':') && s !== b[k]);
      assert.ok(apart, `${m1} ${p1} 와 ${m2} ${p2} 는 같은 요청에 함께 맞을 수 있다`);
    }
  }
});
