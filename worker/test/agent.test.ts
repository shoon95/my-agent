import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import type { query } from '@anthropic-ai/claude-agent-sdk';
import { agentOptions, checkPaths, claudeEnv, runClaude, TOOLS } from '../src/agent.ts';
import type { Offer } from '../src/workspace.ts';

const offer = (resume = false): Offer => ({
  id: 3,
  repo: { name: 'app', url: 'file:///r.git', rules: 'pnpm test를 돌린다.' },
  branch: 'agent/job-3',
  title: '오타',
  instruction: 'README 오타를 고친다.',
  resume,
  attempt: 1,
});

test('파일 도구는 작업 폴더 안만 허용하고, 링크로 밖을 가리키거나 목록에 없는 도구는 거절한다', () => {
  const base = mkdtempSync(join(tmpdir(), 'agent-'));
  const dir = join(base, 'repo');
  mkdirSync(join(dir, 'src'), { recursive: true });
  symlinkSync(base, join(dir, 'up'));
  const allow = { behavior: 'allow' };
  assert.deepEqual(checkPaths('Write', { file_path: 'src/new.ts' }, dir), allow);
  assert.deepEqual(checkPaths('Read', { file_path: join(dir, 'README.md') }, dir), allow);
  assert.deepEqual(checkPaths('Glob', { pattern: 'src/**/*.ts' }, dir), allow);
  assert.deepEqual(checkPaths('Bash', { command: 'pnpm test' }, dir), allow);
  for (const [tool, input] of [
    ['Write', { file_path: '../outside.txt' }],
    ['Edit', { file_path: '/etc/hosts' }],
    ['Write', { file_path: 'up/escape.txt' }],
    ['Read', { file_path: join(base, 'x') }],
    ['Glob', { pattern: '../**' }],
    ['Grep', { path: '/', glob: '*.key' }],
    ['WebFetch', { url: 'https://example.com' }],
  ] as const)
    assert.equal(checkPaths(tool, input, dir).behavior, 'deny', `${tool} ${JSON.stringify(input)}`);
});

test('~로 시작하는 경로(홈 폴더로 풀림)는 모든 경로 칸에서 거절한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-home-'));
  for (const [tool, input] of [
    ['Read', { file_path: '~' }],
    ['Read', { file_path: '~/.ssh/id_rsa' }],
    ['Read', { file_path: '~\\.ssh\\id_rsa' }],
    ['Write', { file_path: '~/.config/my-agent-worker/config.json' }],
    ['Edit', { file_path: '~/.zshrc' }],
    ['Glob', { path: '~/.ssh', pattern: '*' }],
    ['Glob', { pattern: '~/**' }],
    ['Grep', { path: '~' }],
    ['Grep', { path: '~/', glob: '*.key' }],
  ] as const)
    assert.equal(checkPaths(tool, input, dir).behavior, 'deny', `${tool} ${JSON.stringify(input)}`);
});

test('파일 도구로 .git 안(훅·설정)은 고칠 수 없다. 읽기는 된다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-git-'));
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  // 대소문자를 가리지 않는 파일 시스템에서는 .GIT/config도 .git/config다.
  for (const f of ['.git/hooks/post-commit', '.git/config', 'sub/.git/x', '.GIT/config', '.Git/HEAD'])
    for (const tool of ['Write', 'Edit'])
      assert.equal(checkPaths(tool, { file_path: f }, dir).behavior, 'deny', f);
  assert.equal(checkPaths('Read', { file_path: '.git/config' }, dir).behavior, 'allow');
  assert.equal(checkPaths('Write', { file_path: '.gitignore' }, dir).behavior, 'allow');
});

test('Bash의 바깥 연결은 패키지 저장소만 허용한다', () => {
  assert.equal(checkPaths('SandboxNetworkAccess', { host: 'registry.npmjs.org' }, '/w').behavior, 'allow');
  assert.equal(checkPaths('SandboxNetworkAccess', { host: 'evil.example' }, '/w').behavior, 'deny');
});

test('SDK 옵션: 도구·샌드박스·설정 무시·토큰을 넘기지 않음·프롬프트', () => {
  process.env.MY_AGENT_WORKER_TOKEN = 'wk_secret';
  const run = { dir: '/w/jobs/3', offer: offer(true), model: 'opus', signal: new AbortController().signal };
  const o = agentOptions(run, new AbortController());
  assert.deepEqual(o.tools, TOOLS);
  assert.equal(o.cwd, '/w/jobs/3');
  assert.equal(o.model, 'opus');
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.sandbox?.enabled, true);
  assert.equal(o.sandbox?.allowUnsandboxedCommands, false);
  // git 자격 증명 저장 파일과 Claude 로그인 정보도 Bash가 읽지 못한다.
  const home = homedir();
  for (const p of [
    '.ssh',
    '.git-credentials',
    '.config/git/credentials',
    '.claude/.credentials.json',
    '.claude.json',
  ])
    assert.ok(o.sandbox?.filesystem?.denyRead?.includes(join(home, p)), p);
  // .git 전체(commondir·config.worktree·info 등으로 설정을 끼워 넣지 못하게)
  assert.deepEqual(o.sandbox?.filesystem?.denyWrite, ['/w/jobs/3/.git']);
  assert.equal(o.env?.MY_AGENT_WORKER_TOKEN, undefined);
  // 홈 전체와 작업 폴더 뿌리(다른 작업·캐시)는 막고, 이 작업 폴더와 도구 폴더만 다시 연다.
  assert.ok(o.sandbox?.filesystem?.denyRead?.includes(home));
  assert.ok(o.sandbox?.filesystem?.denyRead?.includes('/w'));
  const allowRead = o.sandbox?.filesystem?.allowRead ?? [];
  assert.ok(allowRead.includes('/w/jobs/3'));
  assert.ok(!allowRead.some((p) => p === '/w' || p === '/w/jobs' || p.startsWith('/w/jobs/4')));
  // 다시 연 경로가 자격 증명 경로를 덮지 않는다(allowRead가 denyRead보다 먼저다).
  for (const secret of o.sandbox?.filesystem?.denyRead ?? [])
    if (secret !== home && secret !== '/w')
      assert.ok(!allowRead.some((p) => secret === p || secret.startsWith(p + sep)), secret);
  // 잘 알려진 패키지 관리자 자격 증명 파일은 막혀 있고, 다시 연 도구 폴더가 그 파일을 덮지 않는다.
  for (const p of [
    '.cargo/credentials',
    '.cargo/credentials.toml',
    '.m2/settings.xml',
    '.m2/settings-security.xml',
    '.gradle/gradle.properties',
  ]) {
    const file = join(home, p);
    assert.ok(o.sandbox?.filesystem?.denyRead?.includes(file), p);
    assert.ok(!allowRead.some((a) => file === a || file.startsWith(a + sep)), `${p}가 다시 열리면 안 된다`);
  }
  // Claude 로그인 값은 Bash 명령에서 지운다.
  assert.deepEqual(
    o.sandbox?.credentials?.envVars?.map((v) => [v.name, v.mode]),
    [
      ['CLAUDE_CODE_OAUTH_TOKEN', 'deny'],
      ['ANTHROPIC_API_KEY', 'deny'],
    ],
  );
  assert.ok((o.maxTurns ?? 0) > 0);
  const sp = o.systemPrompt as { append: string };
  assert.match(sp.append, /pnpm test를 돌린다\./);
  assert.match(sp.append, /git log/);
  assert.match(sp.append, /커밋·push하지 않는다/);
  assert.match(sp.append, /테스트/);
  const fresh = agentOptions({ ...run, offer: offer(false) }, new AbortController());
  assert.doesNotMatch((fresh.systemPrompt as { append: string }).append, /이전 컴퓨터/);
});

/** 가짜 query: 주어진 메시지를 흘려보내고, 받은 옵션을 남긴다. */
function fakeQuery(messages: unknown[], seen: { options?: unknown }[]): typeof query {
  return ((args: { options?: unknown }) => {
    seen.push(args);
    return (async function* () {
      for (const m of messages) yield m;
    })();
  }) as unknown as typeof query;
}

test('runClaude: 마지막 답을 돌려주고, 실패 결과와 멈춤을 구분한다', async () => {
  const run = { dir: '/w', offer: offer(), model: 'opus', signal: new AbortController().signal };
  const seen: { options?: unknown }[] = [];
  const said = {
    type: 'assistant',
    parent_tool_use_id: null,
    message: { content: [{ type: 'text', text: '고쳤어요' }] },
  };
  const ok = await runClaude(
    run,
    fakeQuery([said, { type: 'result', subtype: 'success', is_error: false, result: '' }], seen),
  );
  assert.deepEqual(ok, { ok: true, text: '고쳤어요' });
  const turns = await runClaude(run, fakeQuery([{ type: 'result', subtype: 'error_max_turns' }], seen));
  assert.deepEqual(turns, { ok: false, error: 'Claude 실행이 끝나지 못했어요(error_max_turns).' });
  const ctrl = new AbortController();
  ctrl.abort();
  await runClaude({ ...run, signal: ctrl.signal }, fakeQuery([], seen));
  const last = seen.at(-1)?.options as { abortController: AbortController };
  assert.equal(last.abortController.signal.aborted, true);
});

test('Claude 실행에 넘기는 환경 변수는 허용 목록만(GH_TOKEN·클라우드 키·작업자 토큰은 빠진다)', () => {
  const env = claudeEnv({
    PATH: '/bin',
    HOME: '/h',
    LANG: 'ko_KR.UTF-8',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    GH_TOKEN: 'ghp_x',
    GITHUB_TOKEN: 'ghs_x',
    AWS_SECRET_ACCESS_KEY: 'aws',
    MY_AGENT_WORKER_TOKEN: 'wk_x',
    NPM_TOKEN: 'npm',
  });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', LANG: 'ko_KR.UTF-8', CLAUDE_CODE_OAUTH_TOKEN: 'oauth' });
  process.env.GH_TOKEN = 'ghp_leak';
  const o = agentOptions(
    { dir: '/w/jobs/3', offer: offer(false), model: 'opus', signal: new AbortController().signal },
    new AbortController(),
  );
  assert.equal(o.env?.GH_TOKEN, undefined);
  assert.match(String(o.env?.CLAUDE_AGENT_SDK_CLIENT_APP), /^my-agent-worker\//);
  delete process.env.GH_TOKEN;
});
