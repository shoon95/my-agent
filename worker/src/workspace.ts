import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

/** 서버가 스트림으로 보낸 작업(job 이벤트) */
export type Offer = {
  id: number;
  repo: { name: string; url: string; rules: string };
  branch: string;
  title: string;
  instruction: string;
  resume: boolean;
  attempt: number;
};

/** 프로그램 하나를 셸 없이 인자 배열로 실행하고 표준 출력을 돌려준다. 실패하면 던진다(stderr를 담아서). */
export type Exec = (
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs: number },
) => Promise<string>;

export class OfferError extends Error {}

/** 외부 명령 시간 상한: 받기(clone·fetch), 로컬, push·PR */
const FETCH_MS = 10 * 60_000;
const LOCAL_MS = 60_000;
const PUSH_MS = 5 * 60_000;

/**
 * 저장소 주소 검사. https://, ssh://, file://, scp 꼴(user@host:path)만 받는다.
 * 공백·제어 문자, -로 시작하는 값(git 옵션으로 읽힘), ext:: 같은 다른 전송 방식은 거부한다.
 */
export function checkRepoUrl(url: unknown): string {
  // 주소에 넣은 자격 증명(https://토큰@…, ssh://이름:비밀번호@…)은 받지 않는다. 작업 폴더 .git/config에 남아
  // Claude가 읽을 수 있다. 비공개 저장소 인증은 이 컴퓨터의 git 자격 증명 도우미·ssh 키를 쓴다. 오류에 주소를 싣지 않는다.
  const auth = /^(?:https|ssh):\/\/([^/]*)/.exec(String(url))?.[1] ?? '';
  const userinfo = auth.includes('@') ? auth.slice(0, auth.lastIndexOf('@')) : null;
  if (userinfo !== null && (String(url).startsWith('https:') || userinfo.includes(':')))
    throw new OfferError(
      '저장소 주소에 자격 증명이 들어 있어요. 주소에서 빼고 이 컴퓨터의 git 자격 증명 도우미나 ssh 키를 쓰세요.',
    );
  const shape =
    /^(https|ssh|file):\/\/[^/]*\/./.test(String(url)) || /^[\w.-]+@[\w.-]+:[^:]/.test(String(url));
  if (typeof url !== 'string' || url.length > 500 || url.startsWith('-') || /[\s\p{Cc}]/u.test(url) || !shape)
    // 주소에 자격 증명이 섞여 있을 수 있어 오류 글에 입력값을 싣지 않는다.
    throw new OfferError('저장소 주소 모양이 맞지 않아요(https, ssh, file만).');
  return url;
}

/**
 * 작업 브랜치는 서버 규칙(agent/job-<id>)만 받는다. 다른 브랜치를 덮어쓰지 않게.
 * 작업 번호도 양의 정수만 받는다. 작업 폴더(jobs/<id>)를 지우고 만들므로 '..' 같은 값으로 밖을 지우지 않게.
 */
export function checkBranch(branch: unknown, id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new OfferError(`작업 번호가 양의 정수가 아니에요: ${String(id).slice(0, 100)}`);
  if (branch !== `agent/job-${id}`) throw new OfferError(`작업 브랜치 이름이 맞지 않아요: ${String(branch)}`);
  return branch;
}

const run = promisify(execFile);
const SAFE_GIT = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
/** 비밀번호를 묻느라 멈추지 않게 하고, 허용한 전송 방식만 쓴다. */
const ENV = { GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh:file', GH_PROMPT_DISABLED: '1' };

/** 실제 git·gh 실행. 인증은 이 컴퓨터의 git 설정(자격 증명 도우미, ssh 키)과 gh 로그인을 그대로 쓴다. */
export const execFileRun: Exec = async (cmd, args, { cwd, timeoutMs }) => {
  const env = { ...process.env, ...ENV };
  return (await run(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 16 << 20, env })).stdout;
};

/**
 * 작업 폴더. 저장소마다 bare 미러 캐시(repos/<해시>.git)를 두고, 작업마다 캐시에서 따로 clone(jobs/<id>)한다.
 * git worktree 대신 따로 clone하는 이유: .git이 작업 폴더 안에 있어야 Bash 샌드박스가 쓰기를 작업 폴더로만
 * 막아도 커밋할 수 있고, Claude가 캐시를 건드리지 못한다. 정리도 폴더만 지우면 된다.
 */
export class Workspace {
  private readonly root: string;
  private readonly exec: Exec;

  constructor(root: string, exec: Exec = execFileRun) {
    this.root = root;
    this.exec = exec;
  }

  /**
   * 저장소를 받아 작업 브랜치를 준비한다. 원격에 브랜치가 있으면 그 위에서, 없으면 기본 브랜치에서 새로 만든다.
   * fresh: 원격에 작업 브랜치가 없어 새로 만들었다(아직 올린 것이 없다).
   */
  async prepare(offer: Offer): Promise<{ dir: string; note: string; fresh: boolean }> {
    const url = checkRepoUrl(offer.repo.url);
    const branch = checkBranch(offer.branch, offer.id);
    const cache = join(
      this.root,
      'repos',
      `${createHash('sha256').update(url).digest('hex').slice(0, 16)}.git`,
    );
    const dir = join(this.root, 'jobs', String(offer.id));
    await mkdir(join(this.root, 'repos'), { recursive: true });
    await mkdir(join(this.root, 'jobs'), { recursive: true });
    if (existsSync(cache)) await this.git(['-C', cache, 'fetch', '--prune', 'origin'], FETCH_MS);
    else await this.git(['clone', '--mirror', '--', url, cache], FETCH_MS);
    // 남은 폴더(올리지 못한 변경을 보관 폴더로 옮기지 못했던 것 등)는 지우지 않고 보관 폴더로 옮긴다. 옮기지 못하면 시작하지 않는다.
    if (existsSync(dir)) {
      const kept = await this.keep(dir).catch(() => undefined);
      if (!kept)
        throw new OfferError(
          '이전 작업 폴더를 보관 폴더로 옮기지 못해 시작하지 않아요(디스크 공간을 확인해 주세요).',
        );
    }
    const has = (b: string) =>
      this.git(['-C', cache, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}`], LOCAL_MS).then(
        () => true,
        () => false,
      );
    const exists = await has(branch);
    // 미러의 HEAD는 처음 복제할 때의 기본 브랜치를 계속 가리킨다. 새 작업은 지금 원격이 가리키는 기본 브랜치에서 시작한다.
    if (!exists) {
      const head = await this.git(['ls-remote', '--symref', '--', url, 'HEAD'], FETCH_MS);
      const def = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(head)?.[1];
      if (def && (await has(def)))
        await this.git(['-C', cache, 'symbolic-ref', 'HEAD', `refs/heads/${def}`], LOCAL_MS);
    }
    let note: string;
    if (exists) {
      await this.git(['clone', '--branch', branch, '--', cache, dir], FETCH_MS);
      note = offer.resume ? '원격 브랜치에서 이어서 해요.' : '원격에 같은 브랜치가 있어 그 위에서 해요.';
    } else {
      await this.git(['clone', '--', cache, dir], FETCH_MS);
      await this.git(['-C', dir, 'checkout', '-b', branch], LOCAL_MS);
      note = `${offer.resume ? '원격에 브랜치가 없어 ' : ''}기본 브랜치에서 새로 시작해요.`;
    }
    // push는 캐시가 아니라 원래 저장소로 간다.
    await this.git(['-C', dir, 'remote', 'set-url', 'origin', url], LOCAL_MS);
    return { dir, note, fresh: !exists };
  }

  /** 바뀐 것이 있으면 모두 커밋한다(커밋했으면 true). 서명·훅 때문에 멈추지 않게 끈다. */
  async commit(dir: string, message: string): Promise<boolean> {
    if (!(await this.git(['-C', dir, 'status', '--porcelain'], LOCAL_MS)).trim()) return false;
    await this.git(['-C', dir, 'add', '-A'], LOCAL_MS);
    // 하위 저장소 안의 추적 안 된 파일처럼 status에는 보여도 올릴 것이 없으면 commit이 실패하므로 건너뛴다.
    if (!(await this.git(['-C', dir, 'diff', '--cached', '--name-only'], LOCAL_MS)).trim()) return false;
    const args = ['-C', dir, '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', message];
    await this.git(args, LOCAL_MS);
    return true;
  }

  async head(dir: string): Promise<string> {
    return (await this.git(['-C', dir, 'rev-parse', 'HEAD'], LOCAL_MS)).trim();
  }

  /** 작업 브랜치를 원래 저장소에 push한다. 강제 push는 하지 않는다(다른 작업자가 올린 것을 덮어쓰지 않게). */
  async push(dir: string, branch: string): Promise<void> {
    await this.git(['-C', dir, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`], PUSH_MS);
  }

  /** GitHub 저장소이고 gh가 있으면 PR을 만든다(이미 있으면 그 주소). 아니면 undefined. */
  async openPr(
    dir: string,
    offer: Offer,
    body: string,
    log: (l: string) => void,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (!/^(https:\/\/|ssh:\/\/git@|git@)github\.com[/:]/.test(offer.repo.url)) return undefined;
    const gh = (args: string[]) => this.exec('gh', args, { cwd: dir, timeoutMs: PUSH_MS });
    const url = (out: string) => out.match(/^https:\/\/\S+$/m)?.[0];
    try {
      // PR이 없으면 view가 실패한다. gh가 없으면(ENOENT) 그대로 던진다.
      const view = gh(['pr', 'view', offer.branch, '--json', 'url', '--jq', '.url']);
      const found = url(
        await view.catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? Promise.reject(e) : '')),
      );
      if (found || signal?.aborted) return found;
      const title = `작업 #${offer.id}: ${offer.title}`;
      return url(await gh(['pr', 'create', '--head', offer.branch, '--title', title, '--body', body]));
    } catch (e) {
      const err = e as NodeJS.ErrnoException & { stderr?: string };
      log(err.code === 'ENOENT' ? 'gh가 없어 PR은 만들지 않아요.' : `PR을 만들지 못했어요: ${gitText(err)}`);
      return undefined;
    }
  }

  /**
   * 올리지 못한 변경이 있는 작업 폴더를 kept/로 옮겨 남긴다(같은 작업을 다시 받으면 prepare가 jobs/<id>를 지우므로).
   * 옮긴 경로를 돌려준다. kept/는 작업 폴더 밖이라 다음 작업의 Claude는 읽지 못한다.
   */
  async keep(dir: string): Promise<string> {
    await mkdir(join(this.root, 'kept'), { recursive: true });
    const kept = join(
      this.root,
      'kept',
      `${basename(dir)}-${new Date().toISOString().replace(/[:.]/g, '-')}`,
    );
    await rename(dir, kept);
    return kept;
  }

  async remove(dir: string): Promise<void> {
    await rm(dir, { recursive: true, force: true });
  }

  /** 작업 폴더의 훅·fsmonitor를 실행하지 않는다(Claude가 고친 저장소에서 샌드박스 밖 코드가 돌지 않게). */
  private git(args: string[], timeoutMs: number): Promise<string> {
    return this.exec('git', [...SAFE_GIT, ...args], { timeoutMs });
  }
}

/** git·gh 오류 한 줄. fatal·error 줄이 있으면 그것만(로컬 경로가 든 진행 줄은 뺀다). 주소에 섞인 자격 증명은 지운다. */
export function gitText(e: unknown): string {
  const err = e as Error & { stderr?: string };
  const lines = (err.stderr?.trim() || err.message || String(e)).split('\n');
  const main = lines.filter((l) => /^(fatal|error):/.test(l));
  return (main.length ? main : lines.slice(-3))
    .join(' ')
    .replace(/\/\/[^/@\s]+@/g, '//***@')
    .slice(0, 400);
}
