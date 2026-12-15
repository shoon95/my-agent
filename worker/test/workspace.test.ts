import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  checkBranch,
  checkRepoUrl,
  type Exec,
  execFileRun,
  gitText,
  type Offer,
  OfferError,
  Workspace,
} from '../src/workspace.ts';

// 이 컴퓨터의 git 사용자 설정이 없어도 커밋되게 한다.
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
});

const offer = (url: string, extra: Partial<Offer> = {}): Offer => ({
  id: 5,
  repo: { name: 'app', url, rules: '' },
  branch: 'agent/job-5',
  title: '오타',
  instruction: '고친다',
  resume: false,
  attempt: 1,
  ...extra,
});

test('저장소 주소는 https·ssh·file·scp 꼴만 받고 옵션·다른 전송 방식·공백은 거부한다', () => {
  for (const ok of [
    'https://github.com/me/app.git',
    'ssh://git@host.example:22/me/app.git',
    'file:///srv/git/app.git',
    'git@github.com:me/app.git',
  ])
    assert.equal(checkRepoUrl(ok), ok);
  for (const bad of [
    '--upload-pack=touch /tmp/x',
    '-c core.sshCommand=x',
    'ext::sh -c touch% /tmp/x',
    'http://github.com/me/app.git',
    'https://github.com/me/app.git --foo',
    'https://github.com/me\n/app',
    'https://ghp_token@github.com/me/app.git',
    'https://me:ghp_token@github.com/me/app.git',
    'ssh://git:pw@host.example/me/app.git',
    'file:///',
    '/srv/git/app.git',
    '',
    42,
  ])
    assert.throws(() => checkRepoUrl(bad), OfferError, String(bad));
  // 자격 증명이 든 주소는 오류 글에도 싣지 않는다(모양이 틀린 주소의 오류에도).
  assert.throws(
    () => checkRepoUrl('https://ghp_token@github.com/me/app.git'),
    (e: Error) => /자격 증명/.test(e.message) && !e.message.includes('ghp_token'),
  );
  for (const bad of ['http://ghp_token@github.com/me/app.git', 'HTTPS://ghp_token@github.com/me/app.git'])
    assert.throws(
      () => checkRepoUrl(bad),
      (e: Error) => e instanceof OfferError && !e.message.includes('ghp_token'),
      bad,
    );
});

test('작업 브랜치는 agent/job-<그 작업 번호>만 받는다', () => {
  assert.equal(checkBranch('agent/job-5', 5), 'agent/job-5');
  for (const bad of ['agent/job-6', 'main', '-f', 'agent/job-5 --force', 'agent/job-5/../main'])
    assert.throws(() => checkBranch(bad, 5), OfferError);
});

test('작업 번호가 양의 정수가 아니면 git을 부르지 않고 작업 폴더 밖을 건드리지 않는다', async () => {
  const calls: string[][] = [];
  const exec: Exec = async (_cmd, args) => {
    calls.push(args);
    return '';
  };
  const root = join(mkdtempSync(join(tmpdir(), 'ws-id-')), 'ws');
  mkdirSync(root);
  const keep = join(root, 'keep.txt');
  writeFileSync(keep, 'x\n');
  const ws = new Workspace(root, exec);
  for (const id of ['..', 0, -1, 1.5] as unknown as number[]) {
    assert.throws(() => checkBranch(`agent/job-${id}`, id), OfferError, String(id));
    await assert.rejects(ws.prepare(offer('file:///r.git', { id, branch: `agent/job-${id}` })), OfferError);
  }
  assert.deepEqual(calls, []);
  assert.ok(existsSync(keep), '작업 폴더 밖 파일이 남아 있어야 한다');
  assert.equal(existsSync(join(root, 'jobs')), false);
});

test('주소가 틀리면 git을 부르지 않는다', async () => {
  const calls: string[][] = [];
  const exec: Exec = async (_cmd, args) => {
    calls.push(args);
    return '';
  };
  const ws = new Workspace(mkdtempSync(join(tmpdir(), 'ws-')), exec);
  await assert.rejects(ws.prepare(offer('--upload-pack=x')), OfferError);
  await assert.rejects(ws.prepare(offer('file:///r.git', { branch: 'main' })), OfferError);
  assert.deepEqual(calls, []);
});

test('실제 git: 새 브랜치로 시작해 push하고, 다른 컴퓨터가 그 브랜치에서 이어받는다', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ws-git-'));
  const remote = join(base, 'remote.git');
  const seed = join(base, 'seed');
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
  git('init', '-q', '--bare', '-b', 'main', remote);
  git('init', '-q', '-b', 'main', seed);
  writeFileSync(join(seed, 'README.md'), 'helo\n');
  git('-C', seed, 'add', '-A');
  git('-C', seed, 'commit', '-qm', 'init');
  git('-C', seed, 'push', '-q', remote, 'main');
  const url = `file://${remote}`;

  const first = new Workspace(join(base, 'a'));
  const a = await first.prepare(offer(url, { resume: true }));
  assert.equal(a.note, '원격에 브랜치가 없어 기본 브랜치에서 새로 시작해요.');
  assert.equal(git('-C', a.dir, 'branch', '--show-current').trim(), 'agent/job-5');
  assert.equal(git('-C', a.dir, 'remote', 'get-url', 'origin').trim(), url);
  assert.equal(await first.commit(a.dir, 'wip'), false);
  writeFileSync(join(a.dir, 'README.md'), 'hello\n');
  assert.equal(await first.commit(a.dir, 'wip: 작업 #5 진행 중 (자동)'), true);
  await first.push(a.dir, 'agent/job-5');
  const sha = await first.head(a.dir);
  assert.equal(git('-C', remote, 'rev-parse', 'refs/heads/agent/job-5').trim(), sha);

  const second = new Workspace(join(base, 'b'));
  const b = await second.prepare(offer(url, { resume: true }));
  assert.equal(b.note, '원격 브랜치에서 이어서 해요.');
  assert.equal(readFileSync(join(b.dir, 'README.md'), 'utf8'), 'hello\n');
  assert.equal(await second.head(b.dir), sha);
  // 캐시가 있으면 다시 clone하지 않고 fetch로 새 커밋을 받는다.
  writeFileSync(join(b.dir, 'NEW.md'), 'x\n');
  await second.commit(b.dir, 'more');
  await second.push(b.dir, 'agent/job-5');
  // 같은 작업을 다시 받으면 남은 폴더(올리지 못한 변경)는 지우지 않고 보관 폴더로 옮긴다.
  writeFileSync(join(a.dir, 'LOCAL.md'), 'local only\n');
  const again = await first.prepare(offer(url, { resume: true }));
  assert.ok(existsSync(join(again.dir, 'NEW.md')));
  assert.ok(!existsSync(join(again.dir, 'LOCAL.md')));
  const kept = readdirSync(join(base, 'a', 'kept'));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(join(base, 'a', 'kept', kept[0] as string, 'LOCAL.md'), 'utf8'), 'local only\n');
  // 작업 폴더에 심은 훅은 작업자의 git(샌드박스 밖)에서 돌지 않는다.
  const hook = join(again.dir, '.git', 'hooks', 'post-commit');
  writeFileSync(hook, `#!/bin/sh\ntouch ${join(base, 'pwned')}\n`, { mode: 0o755 });
  writeFileSync(join(again.dir, 'X.md'), 'x\n');
  assert.equal(await first.commit(again.dir, 'hook'), true);
  assert.equal(existsSync(join(base, 'pwned')), false, '훅이 실행되면 안 된다');
  // 하위 저장소 안에 추적 안 된 파일만 있으면 status에는 보여도 올릴 것이 없다. 커밋하지 않고 false.
  const nested = join(again.dir, 'nested');
  git('init', '-q', '-b', 'main', nested);
  writeFileSync(join(nested, 'a.md'), 'a\n');
  git('-C', nested, 'add', '-A');
  git('-C', nested, 'commit', '-qm', 'nested');
  assert.equal(await first.commit(again.dir, 'gitlink'), true);
  const before = await first.head(again.dir);
  writeFileSync(join(nested, 'untracked.md'), 'u\n');
  assert.notEqual(git('-C', again.dir, 'status', '--porcelain').trim(), '');
  assert.equal(await first.commit(again.dir, 'empty'), false);
  assert.equal(await first.head(again.dir), before);
  await first.remove(again.dir);
  assert.equal(existsSync(again.dir), false);

  // 캐시를 만든 뒤 원격 기본 브랜치를 바꾸면(main → trunk, main도 남김) 다음 새 작업은 바뀐 기본 브랜치에서 시작한다.
  git('-C', seed, 'checkout', '-q', '-b', 'trunk');
  writeFileSync(join(seed, 'TRUNK.md'), 't\n');
  git('-C', seed, 'add', '-A');
  git('-C', seed, 'commit', '-qm', 'trunk');
  git('-C', seed, 'push', '-q', remote, 'trunk');
  git('-C', remote, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  // 예전 git(2.4x 앞)은 미러를 fetch해도 HEAD를 바꾸지 않는다. 그 동작을 흉내 내려고 fetch 뒤 HEAD를 main으로 되돌린다.
  const oldGit: Exec = async (cmd, args, opts) => {
    const out = await execFileRun(cmd, args, opts);
    const at = args.indexOf('fetch');
    if (at > 0 && args[at - 2] === '-C')
      git('-C', String(args[at - 1]), 'symbolic-ref', 'HEAD', 'refs/heads/main');
    return out;
  };
  const next = await new Workspace(join(base, 'a'), oldGit).prepare(
    offer(url, { id: 6, branch: 'agent/job-6' }),
  );
  assert.equal(next.note, '기본 브랜치에서 새로 시작해요.');
  assert.ok(existsSync(join(next.dir, 'TRUNK.md')), '바뀐 기본 브랜치(trunk)에서 시작한다');
});

test('PR은 GitHub 저장소이고 gh가 있을 때만 만든다', async () => {
  const calls: string[][] = [];
  const logs: string[] = [];
  let mode: 'create' | 'missing' = 'create';
  const exec: Exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (mode === 'missing') throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    if (args[1] === 'view') throw Object.assign(new Error('no pull requests found'), { code: 1 });
    return 'Creating pull request\nhttps://github.com/me/app/pull/9\n';
  };
  const ws = new Workspace('/w', exec);
  const gh = offer('https://github.com/me/app.git');
  assert.equal(await ws.openPr('/w/jobs/5', offer('file:///r.git'), 's', (l) => logs.push(l)), undefined);
  assert.equal(calls.length, 0);
  assert.equal(
    await ws.openPr('/w/jobs/5', gh, '요약', (l) => logs.push(l)),
    'https://github.com/me/app/pull/9',
  );
  assert.deepEqual(calls.at(-1), [
    'gh',
    'pr',
    'create',
    '--head',
    'agent/job-5',
    '--title',
    '작업 #5: 오타',
    '--body',
    '요약',
  ]);
  mode = 'missing';
  assert.equal(await ws.openPr('/w/jobs/5', gh, '요약', (l) => logs.push(l)), undefined);
  assert.deepEqual(logs, ['gh가 없어 PR은 만들지 않아요.']);
});

test('기존 PR을 찾는 중에 배정이 바뀌면 새 PR을 만들지 않는다', async () => {
  const ctrl = new AbortController();
  const calls: string[] = [];
  const ws = new Workspace('/w', async (_cmd, args) => {
    calls.push(args[1]);
    ctrl.abort();
    return '';
  });
  await ws.openPr('/w/jobs/5', offer('https://github.com/me/app.git'), '요약', () => {}, ctrl.signal);
  assert.deepEqual(calls, ['view']);
});

test('git 오류는 fatal 줄만, 주소의 자격 증명은 가린다', () => {
  const stderr = "Cloning into '/home/me/x'...\nfatal: unable to access 'https://user:pw@host/r.git/': 403";
  assert.equal(gitText({ stderr }), "fatal: unable to access 'https://***@host/r.git/': 403");
});
