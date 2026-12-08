import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { GithubFetch } from '../src/adapters/github/client.ts';
import { createApp } from '../src/compose.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { GITHUB_TOOLS } from '../src/modules/bots/permissions.ts';
import { ciState, classify, type PrSnapshot, parseRepo } from '../src/modules/github/overview.ts';
import { PR_BOT_ID } from '../src/modules/github/template.ts';
import { type GithubToolContext, githubToolKit, prOverview } from '../src/modules/github/tools.ts';
import type { Routine } from '../src/modules/routines/store.ts';
import { FakeRunner } from './fake-runner.ts';

const TOKEN = 'ghp_TESTONLY_abcdefghijklmnopqrstuvwxyz0123';

// --- 저장소 주소

test('저장소 주소: GitHub https·ssh 주소에서 owner/repo를 뽑고, 다른 곳은 null', () => {
  const ok =
    'https://github.com/A/b.git https://github.com/A/b https://github.com/A/b/ git@github.com:A/b.git ssh://git@github.com/A/b.git ssh://git@github.com:22/A/b';
  for (const u of ok.split(' ')) assert.deepEqual(parseRepo(u), { owner: 'A', name: 'b' }, u);
  const bad =
    'https://gitlab.com/o/r.git https://github.com.evil.invalid/o/r https://github.com/o https://github.com/o/r/tree/main git@github.com:o/..';
  for (const u of bad.split(' ')) assert.equal(parseRepo(u), null, u);
});

// --- 나누기(코드로 하는 분류)

const empty = { failedChecks: [], changesRequested: [], approvedBy: [], pendingReviewers: [] };
const pr = (o: Partial<PrSnapshot> = {}): PrSnapshot => ({
  number: 1,
  title: 't',
  url: 'u',
  author: 'me',
  draft: false,
  mergeable: true,
  ci: 'ok',
  ...empty,
  unresolvedThreads: null,
  ...o,
});
const sort = (p: PrSnapshot, me: string | null = 'me') => {
  const c = classify(p, me);
  return `${c.bucket}: ${c.reasons.join(', ')}`;
};

test('분류: 내 PR의 충돌·CI 실패·변경 요청·풀리지 않은 스레드는 확인할 곳', () => {
  assert.equal(sort(pr({ mergeable: false })), 'check: 충돌');
  assert.equal(sort(pr({ ci: 'failure', failedChecks: ['test', 'lint'] })), 'check: CI 실패(test, lint)');
  assert.equal(sort(pr({ changesRequested: ['rev'] })), 'check: 변경 요청(rev)');
  assert.equal(sort(pr({ unresolvedThreads: 2 })), 'check: 풀리지 않은 리뷰 스레드 2개');
  // 문제가 여럿이면 모두 적는다. CI가 도는 중이어도 문제가 먼저다.
  assert.equal(
    sort(pr({ mergeable: false, ci: 'pending', unresolvedThreads: 1 })),
    'check: 충돌, 풀리지 않은 리뷰 스레드 1개',
  );
});

test('분류: 초안, 남의 PR의 문제, CI 도는 중, 다른 사람 리뷰 대기는 기다리는 중', () => {
  assert.equal(sort(pr({ draft: true, mergeable: false })), 'wait: 초안');
  assert.equal(sort(pr({ author: 'other', ci: 'failure' })), 'wait: CI 실패, 작성자가 고칠 차례');
  assert.equal(sort(pr({ ci: 'pending' })), 'wait: CI 도는 중');
  assert.equal(sort(pr({ ci: 'unknown' })), 'wait: CI 상태 모름');
  assert.equal(sort(pr({ pendingReviewers: ['rev', '팀 core'] })), 'wait: 리뷰 기다림(rev, 팀 core)');
});

test('분류: 문제·대기가 없으면 승인할 곳. 나에게 온 리뷰 요청은 기다림이 아니다', () => {
  assert.equal(sort(pr()), 'approve: CI 통과, 리뷰 지적 없음');
  assert.equal(sort(pr({ approvedBy: ['rev'] })), 'approve: CI 통과, 승인 rev');
  assert.equal(sort(pr({ author: 'other', pendingReviewers: ['ME'] })), 'approve: CI 통과, 리뷰 지적 없음');
  assert.equal(
    sort(pr({ mergeable: null })),
    'approve: CI 통과, 리뷰 지적 없음, 충돌 여부는 GitHub이 아직 계산 중',
  );
  // 토큰이 없어 내가 누군지 모르면 모든 PR을 내 PR로 본다.
  assert.equal(sort(pr({ author: 'other', ci: 'failure' }), null), 'check: CI 실패');
});

test('CI 상태: check run과 commit status를 합친다. 실패가 도는 중보다 먼저다', () => {
  const run = (status: string, conclusion: string | null, name = 'c') => ({ name, status, conclusion });
  const ci = (runs: ReturnType<typeof run>[], statuses: { context: string; state: string }[] = []) =>
    ciState({ check_runs: runs }, { statuses });
  assert.deepEqual(ci([]), { ci: 'ok', failed: [] });
  assert.deepEqual(ci([run('completed', 'success'), run('completed', 'skipped')]), { ci: 'ok', failed: [] });
  assert.equal(ci([run('in_progress', null)]).ci, 'pending');
  assert.equal(ci([], [{ context: 's', state: 'pending' }]).ci, 'pending');
  const failed = ci(
    [run('in_progress', null), run('completed', 'timed_out', 'e2e')],
    [{ context: 'ci/x', state: 'error' }],
  );
  assert.deepEqual(failed, { ci: 'failure', failed: ['e2e', 'ci/x'] });
});

// --- GitHub 읽기(가짜 GitHub)

type Sent = { url: string; method: string; auth: string | null; body: string | null };

/** 가짜 GitHub. o/r 저장소에 PR 1~6이 열려 있다. */
function fakeGithub(o: { failWith?: string } = {}) {
  const sent: Sent[] = [];
  const checks = [{ name: 'test', status: 'completed', conclusion: 'failure' }];
  const prs: Record<number, Record<string, unknown>> = {
    1: { author: 'me', state: 'clean' },
    2: { author: 'me', state: 'unstable', checks },
    3: { author: 'me', draft: true },
    4: { author: 'me', state: 'dirty', mergeable: false },
    5: { author: 'me', state: 'clean', reviews: [{ user: { login: 'rev' }, state: 'CHANGES_REQUESTED' }] },
    6: { author: 'other', state: 'unstable', checks },
  };
  const item = (n: number) => ({
    number: n,
    title: `PR ${n}\n줄바꿈`,
    html_url: `https://github.com/o/r/pull/${n}`,
    user: { login: prs[n]?.author },
    draft: !!prs[n]?.draft,
    state: 'open',
    head: { sha: `sha${n}` },
    requested_reviewers: [],
    requested_teams: [],
  });
  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const fetch: GithubFetch = async (url, init) => {
    const auth = new Headers(init.headers).get('authorization');
    sent.push({ url, method: init.method ?? 'GET', auth, body: (init.body as string) ?? null });
    if (o.failWith) throw new Error(o.failWith);
    const path = url.replace('https://api.github.com', '');
    const threads = { nodes: [{ isResolved: false }, { isResolved: true }] };
    const nodes = [{ number: 1, reviewThreads: threads }];
    if (path === '/graphql')
      return json({ data: { viewer: { login: 'me' }, repository: { pullRequests: { nodes } } } });
    if (path.startsWith('/repos/o/r/pulls?')) return json([1, 2, 3, 4, 5, 6].map(item));
    let m = /^\/repos\/o\/r\/pulls\/(\d+)$/.exec(path);
    if (m) {
      const n = Number(m[1]);
      if (!prs[n]) return json({ message: 'Not Found' }, 404);
      return json({ ...item(n), mergeable: prs[n].mergeable ?? true, mergeable_state: prs[n].state });
    }
    m = /^\/repos\/o\/r\/pulls\/(\d+)\/reviews/.exec(path);
    if (m) return json(prs[Number(m[1])]?.reviews ?? []);
    m = /^\/repos\/o\/r\/commits\/sha(\d+)\/check-runs/.exec(path);
    if (m) return json({ check_runs: prs[Number(m[1])]?.checks ?? [] });
    if (/^\/repos\/o\/r\/commits\/sha\d+\/status/.test(path)) return json({ statuses: [] });
    return json({ message: 'Not Found' }, 404);
  };
  return { fetch, sent };
}

const ctxFor = (
  fetch: GithubFetch,
  token?: string,
  repos = ['https://github.com/o/r.git'],
): GithubToolContext => {
  const projects = () => repos.map((repo, i) => ({ name: `프로젝트${i}`, repo }));
  return { projects, token: () => (token ? { token } : {}), fetch };
};
const budget = (maxCalls = 50) => ({ calls: 0, maxCalls });

test('모아 보기(토큰 없음): REST만 읽고 인증 헤더를 보내지 않는다. 모든 PR을 내 PR로 나눈다', async () => {
  const gh = fakeGithub();
  const b = budget();
  const text = await prOverview(ctxFor(gh.fetch), b, {});
  assert.ok(gh.sent.every((s) => s.auth === null && s.method === 'GET'));
  // 목록 1 + clean·충돌은 PR·리뷰 2번, CI를 봐야 하면 4번, 초안은 0번
  assert.equal(b.calls, 1 + 2 + 4 + 0 + 2 + 2 + 4);
  assert.equal(gh.sent.length, b.calls);
  assert.match(text, /인증: 없음/);
  assert.match(
    text,
    /## o\/r\n확인할 곳 \(4\)\n- #2 PR 2 줄바꿈 \(작성 me\) — CI 실패\(test\) · https:\/\/github.com\/o\/r\/pull\/2/,
  );
  const rest =
    /- #4 .* — 충돌 · \S+\n- #5 .* — 변경 요청\(rev\) · \S+\n- #6 .* — CI 실패\(test\) · \S+\n승인할 곳 \(1\)\n- #1 .* — CI 통과, 리뷰 지적 없음 · \S+\n기다리는 중 \(1\)\n- #3 .* — 초안/;
  assert.match(text, rest);
});

test('모아 보기(토큰): 토큰은 헤더로만 가고 결과 글에는 없다. 토큰 주인을 알고 스레드 수를 센다', async () => {
  const gh = fakeGithub();
  const text = await prOverview(ctxFor(gh.fetch, TOKEN), budget(), {});
  assert.ok(gh.sent.every((s) => s.auth === `Bearer ${TOKEN}`));
  assert.ok(gh.sent.every((s) => !s.url.includes(TOKEN) && !s.body?.includes(TOKEN)));
  assert.equal(gh.sent.filter((s) => s.url.endsWith('/graphql')).length, 1);
  assert.ok(!text.includes(TOKEN) && !text.includes(TOKEN.slice(-8)));
  assert.match(text, /- #1 .* — 풀리지 않은 리뷰 스레드 1개/);
  // 남의 PR(#6)은 CI가 실패해도 작성자가 고칠 차례다.
  assert.match(text, /- #6 .* — CI 실패\(test\), 작성자가 고칠 차례/);
});

test('모아 보기: 오류 글에 토큰을 넣지 않는다(바깥 오류 메시지를 그대로 쓰지 않는다)', async () => {
  const gh = fakeGithub({ failWith: `connect failed: ${TOKEN}` });
  const text = await prOverview(ctxFor(gh.fetch, TOKEN), budget(), {});
  assert.ok(!text.includes(TOKEN));
  assert.match(text, /읽지 못했어요: GitHub에 연결하지 못했어요/);
});

test('모아 보기: 호출 상한에 닿으면 더 부르지 않고 못 본 PR을 적는다. 상한은 한 실행의 모든 호출을 합쳐 센다', async () => {
  const gh = fakeGithub();
  const b = budget(6);
  const text = await prOverview(ctxFor(gh.fetch), b, {});
  assert.equal(gh.sent.length, 6);
  assert.match(text, /확인 못 함 \(\d\): .*#6 — 한 번 실행에서 GitHub 호출은 6번까지예요/);
  const again = await prOverview(ctxFor(gh.fetch), b, {});
  assert.equal(gh.sent.length, 6);
  assert.match(again, /읽지 못했어요: 한 번 실행에서 GitHub 호출은 6번까지예요/);
});

test('모아 보기: 등록한 저장소만, PR 번호를 주면 그 PR만 읽는다', async () => {
  const gh = fakeGithub();
  const b = budget();
  const ov = (args: { repo?: string; number?: number }, repos?: string[]) =>
    prOverview(ctxFor(gh.fetch, undefined, repos), b, args);
  assert.match(await ov({}, ['https://gitlab.com/o/r.git']), /등록한 GitHub 저장소가 없어요/);
  assert.match(await ov({ repo: 'evil/repo' }), /등록한 저장소가 아니에요/);
  assert.match(await ov({ number: 2 }), /repo\)도 하나 정해/);
  assert.equal(gh.sent.length, 0);
  assert.match(await ov({ repo: 'O/R', number: 2 }), /확인할 곳 \(1\)\n- #2 /);
  assert.equal(b.calls, 4); // PR 하나, 리뷰, check run, status
  assert.match(await ov({ repo: '프로젝트0', number: 99 }), /찾을 수 없어요\. 비공개/);
});

test('도구 묶음: 설정에 적은 봇만 쓴다(기본으로 열지 않는다)', () => {
  const kit = githubToolKit(ctxFor(fakeGithub().fetch));
  const grants = [{ name: 'WebSearch', level: 'always' as const }];
  assert.deepEqual(kit.withDefaults(grants), grants);
  assert.ok(kit.owns(GITHUB_TOOLS.prOverview));
  assert.deepEqual(kit.openTools(), [GITHUB_TOOLS.prOverview]);
});

// --- HTTP: 토큰, 템플릿, 실행 연결

const SIGNUP = 'signup-code-123456';
const runner = new FakeRunner();
const gh = fakeGithub();
const app = createApp(
  { ...loadConfig({ SIGNUP_CODE: SIGNUP }), dataDir: ':memory:', secretsKey: randomBytes(32) },
  openDb(':memory:'),
  runner,
  { githubFetch: gh.fetch },
);
let base = '';
let me = '';
async function api<T = Record<string, unknown>>(path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${me}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text) as T, text };
}

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const r = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ email: 'me@example.invalid', password: 'password-1', signupCode: SIGNUP }),
  });
  me = ((await r.json()) as { token: string }).token;
});
after(() => {
  app.server.close();
  app.server.closeAllConnections();
});

test('GitHub 토큰: 보관함에 넣고 응답에는 설정됨과 끝 4자만 준다. 지우면 설정 안 됨', async () => {
  assert.deepEqual((await api('/v1/github')).body, { token: { set: false, hint: null } });
  assert.equal((await api('/v1/github/token', 'PUT', { token: 'a b' })).status, 400);
  const put = await api('/v1/github/token', 'PUT', { token: TOKEN });
  assert.equal(put.status, 200);
  assert.deepEqual(put.body, { token: { set: true, hint: TOKEN.slice(-4) } });
  assert.ok(!put.text.includes(TOKEN.slice(0, -4)));
  assert.deepEqual((await api('/v1/github/token', 'DELETE')).body, { token: { set: false, hint: null } });
});

type Template = {
  bot: { id: string; model: string; tools: unknown[] };
  routines: Routine[];
  webhookSkipped: boolean;
};

test('PR 정리 템플릿: 봇과 꺼 둔 조용한 루틴 두 개(아침 예약, PR 웹훅)를 만든다. 두 번째는 409', async () => {
  const r = await api<Template>('/v1/bot-templates/pr-digest', 'POST');
  assert.equal(r.status, 200, r.text);
  const { bot, routines, webhookSkipped } = r.body;
  assert.deepEqual([bot.id, bot.model, webhookSkipped], [PR_BOT_ID, 'haiku', false]);
  assert.deepEqual(bot.tools, [{ name: GITHUB_TOOLS.prOverview, level: 'always' }]);
  const [morning, hook] = routines;
  const rows = routines.map((x) => `${x.name}/${x.trigger}/${x.enabled}/${x.quiet}`);
  assert.deepEqual(rows, ['아침 PR 정리/schedule/false/true', 'PR 이벤트/webhook/false/true']);
  assert.deepEqual(morning?.schedule, { kind: 'daily', time: '08:30' });
  assert.deepEqual(hook?.webhook?.events, ['pull_request', 'pull_request_review']);
  // 비밀을 받기 전에는 어떤 요청도 401이다.
  const sent = await fetch(`${base}/v1/hooks/${hook?.webhook?.hookId}`, { method: 'POST', body: '{}' });
  assert.equal(sent.status, 401);
  assert.equal((await api('/v1/bot-templates/pr-digest', 'POST')).status, 409);
});

test('실행: PR 정리 봇 실행에 GitHub 도구 묶음이 붙고, 도구는 보관함 토큰을 헤더로만 쓴다', async () => {
  await api('/v1/github/token', 'PUT', { token: TOKEN });
  await api('/v1/projects', 'POST', { name: '에이전트', repo: 'git@github.com:o/r.git' });
  const user = app.accounts.authenticate(`Bearer ${me}`);
  assert.ok(user);
  runner.calls = [];
  await app.scope(user).chat.send('지금 PR 정리해 줘', () => {}, PR_BOT_ID);
  const call = runner.calls[0];
  assert.ok(call?.grants.some((g) => g.name === GITHUB_TOOLS.prOverview && g.level === 'always'));
  assert.ok(!call?.prompt.includes(TOKEN) && !call?.systemPrompt.includes(TOKEN));
  const kit = call?.toolKits?.find((k) => k.server === 'github');
  assert.ok(kit);
  // SDK MCP 서버 안의 도구 핸들러를 직접 불러 본다(실제 실행에서는 SDK가 부른다).
  type Handler = (a: unknown, x: unknown) => Promise<{ content: { text: string }[] }>;
  const server = kit.build([GITHUB_TOOLS.prOverview]) as unknown as {
    instance: { _registeredTools: Record<string, { handler: Handler }> };
  };
  gh.sent.length = 0;
  const text = (await server.instance._registeredTools.pr_overview?.handler({}, {}))?.content[0]?.text ?? '';
  assert.match(text, /## o\/r/);
  assert.ok(!text.includes(TOKEN));
  assert.ok(gh.sent.length > 0 && gh.sent.every((s) => s.auth === `Bearer ${TOKEN}`));
});
