import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Options, query } from '@anthropic-ai/claude-agent-sdk';
import { defaultConfigPath } from './config.ts';
import { VERSION } from './info.ts';
import type { Offer } from './workspace.ts';

/** 한 작업에서 도구를 쓸 수 있는 횟수(끝없이 돌지 않게) */
export const MAX_TURNS = 200;
/** 작업자가 쓰는 도구: 파일 읽기·쓰기·편집·찾기와 Bash(샌드박스 안) */
export const TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'];
/** Bash가 연결할 수 있는 곳: 의존성 설치용 패키지 저장소만(코드·비밀을 밖으로 보내지 못하게) */
export const NETWORK_HOSTS = (
  'registry.npmjs.org registry.yarnpkg.com pypi.org files.pythonhosted.org ' +
  'index.crates.io static.crates.io proxy.golang.org sum.golang.org'
).split(' ');
/**
 * Bash가 읽지 못하는 곳(홈 기준): 자격 증명(git 자격 증명 저장 파일, Claude 로그인 포함)과 작업자 설정.
 * ~/.claude는 폴더 전체가 아니라 로그인 파일만 막는다. Bash가 실행 전에 이 폴더의 셸 준비 파일을 읽기 때문이다.
 * 파일 도구는 이 목록을 쓰지 않는다. checkPaths가 작업 폴더 밖을 통째로 막아 이 목록보다 넓게 막는다.
 */
const SECRET_PATHS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.netrc',
  '.npmrc',
  '.git-credentials',
  '.config/git/credentials',
  '.config/gh',
  '.config/my-agent-worker',
  '.claude/.credentials.json',
  '.claude.json',
  // 패키지 관리자의 레지스트리 토큰·저장소 비밀번호
  '.cargo/credentials',
  '.cargo/credentials.toml',
  '.m2/settings.xml',
  '.m2/settings-security.xml',
  '.gradle/gradle.properties',
];

/**
 * 홈 폴더는 통째로 읽지 못하게 막고(다른 저장소·개인 파일), Bash가 명령을 돌리는 데 필요한 곳만 다시 연다(홈 기준).
 * 언어·패키지 관리자의 설치 폴더와 캐시, git 사용자 설정, Claude Code가 Bash 전에 읽는 셸 준비 파일이다.
 * 자격 증명 경로(SECRET_PATHS)와 겹치지 않는다. 다시 연 경로는 막은 경로보다 먼저라서 겹치면 막은 것이 풀린다.
 */
export const HOME_READ = [
  '.claude/shell-snapshots',
  '.gitconfig',
  '.config/git/config',
  '.config/git/ignore',
  '.cache',
  '.local/bin',
  '.local/share/pnpm',
  '.local/share/mise',
  '.npm',
  '.pnpm-store',
  '.yarn',
  '.bun',
  '.deno',
  '.nvm',
  '.fnm',
  '.volta',
  '.asdf',
  '.pyenv',
  '.rbenv',
  // 자격 증명 파일이 같은 폴더에 있는 도구는 실행 파일·캐시 하위 폴더만 연다(다시 연 경로가 막은 경로보다 먼저다).
  '.cargo/bin',
  '.cargo/registry',
  '.cargo/git',
  '.rustup',
  'go',
  '.gradle/caches',
  '.gradle/wrapper',
  '.m2/repository',
  'Library/pnpm',
  'Library/Caches',
];

/**
 * Claude 실행에 넘기는 환경 변수(이름이 정확히 같은 것만). 셸·언어 설정, 임시 폴더, 프록시·인증서, Claude 로그인.
 * 그 밖의 값(GH_TOKEN, 클라우드 키 등)은 넘기지 않는다. git·gh 인증은 작업자 프로그램이 샌드박스 밖에서 직접 쓴다.
 */
export const ENV_KEEP = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  // Windows에서 프로그램을 찾고 돌리는 데 필요한 값
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'ComSpec',
  'PATHEXT',
];
/** Claude 실행에는 넘기지만 Bash(샌드박스 안 명령)에는 보이지 않게 지우는 값 */
const CLAUDE_ONLY_ENV = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];

/** 넘길 환경 변수만 고른다. */
export function claudeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ENV_KEEP) {
    const v = env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export type AgentRun = { dir: string; offer: Offer; model: string; signal: AbortSignal };
export type AgentResult = { ok: true; text: string } | { ok: false; error: string };
export type Agent = (run: AgentRun) => Promise<AgentResult>;

export type Decision = { behavior: 'allow' } | { behavior: 'deny'; message: string };

/** 시스템 프롬프트(Claude Code 기본 프롬프트 뒤에 붙인다) */
export function systemAppend(offer: Offer): string {
  return [
    '# 작업자 규칙',
    `너는 사용자의 컴퓨터에서 저장소 "${offer.repo.name}"의 코드 작업을 맡았다. 사람에게 물어볼 수 없으니 지시만 보고 끝까지 한다.`,
    `- 지금 폴더가 작업 브랜치 ${offer.branch}의 저장소다. 이 폴더 밖 파일은 읽거나 쓰지 않는다.`,
    '- 브랜치를 바꾸거나 커밋·push하지 않는다(.git 폴더는 쓸 수 없다). 커밋·push와 PR은 작업자 프로그램이 한다.',
    '- 작업 중 바뀐 파일은 작업자 프로그램이 몇 분마다 임시 커밋으로 올리고, 끝나면 마지막 커밋을 올린다.',
    '- 끝나면 저장소의 테스트(있으면 lint·타입 검사도)를 돌려 통과하는지 확인한다.',
    offer.resume
      ? '- 이 브랜치에 이전 컴퓨터가 하던 작업이 있다. git log와 git diff로 어디까지 했는지 보고 이어서 한다.'
      : '',
    '- 마지막 답은 무엇을 바꿨고 어떻게 확인했는지 짧게 요약한다. 이 글이 결과로 사용자에게 간다.',
    offer.repo.rules.trim() && `\n# 프로젝트 규칙\n${offer.repo.rules.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function userPrompt(offer: Offer): string {
  return `작업 #${offer.id}: ${offer.title}\n\n${offer.instruction}`;
}

/** Agent SDK query()에 넘길 옵션 */
export function agentOptions(run: AgentRun, abortController: AbortController): Options {
  const decide = async (tool: string, input: Record<string, unknown>) => checkPaths(tool, input, run.dir);
  return {
    cwd: run.dir,
    model: run.model,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: systemAppend(run.offer) },
    tools: TOOLS,
    maxTurns: MAX_TURNS,
    abortController,
    // 이 컴퓨터의 사용자 설정(권한, 훅)과 저장소의 .claude 설정을 읽지 않는다. 규칙은 프롬프트로만 준다.
    settingSources: [],
    // 작업 시작은 앱에서 사람이 승인했으므로 도구마다 묻지 않는다. 대신 아래 검사가 저장소 밖을 막는다.
    permissionMode: 'default',
    // Bash는 OS 샌드박스 안에서만 돈다: 쓰기는 작업 폴더(와 임시 폴더)만, 자격 증명·작업자 설정은 읽지 못하고,
    // 연결은 패키지 저장소만(SandboxNetworkAccess를 checkPaths가 정한다).
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: {
        // 홈 전체와 작업 폴더 뿌리(다른 작업의 폴더, 저장소 캐시)를 막고, 이 작업 폴더와 필요한 도구 폴더만 다시 연다.
        denyRead: [
          os.homedir(),
          path.dirname(path.dirname(run.dir)),
          ...SECRET_PATHS.map((p) => path.join(os.homedir(), p)),
          defaultConfigPath(),
        ],
        allowRead: [run.dir, ...HOME_READ.map((p) => path.join(os.homedir(), p))],
        // 작업자 프로그램이 샌드박스 밖에서 git을 부르므로 .git 폴더 전체를 쓰지 못하게 한다.
        // 훅·config만 막으면 commondir·config.worktree·info 등으로 다른 설정을 끼워 넣어 샌드박스 밖에서 명령을 돌릴 수 있다.
        denyWrite: [path.join(run.dir, '.git')],
      },
      // Claude 로그인 값은 Claude 실행에만 쓰고 Bash 명령에는 보이지 않게 한다.
      credentials: { envVars: CLAUDE_ONLY_ENV.map((name) => ({ name, mode: 'deny' as const })) },
    },
    // 필요한 환경 변수만 넘긴다(작업자 토큰, GH_TOKEN 같은 다른 비밀은 넘기지 않는다).
    // 인증은 이 컴퓨터의 Claude 로그인(또는 CLAUDE_CODE_OAUTH_TOKEN)을 그대로 쓴다.
    env: { ...claudeEnv(process.env), CLAUDE_AGENT_SDK_CLIENT_APP: `my-agent-worker/${VERSION}` },
    // 읽기 도구는 권한 확인 없이 열려 canUseTool이 불리지 않으므로, 모든 도구 호출 전에 도는 훅에서 경로를 본다.
    hooks: {
      PreToolUse: [
        {
          onFailure: 'block',
          hooks: [
            async (input) => {
              if (input.hook_event_name !== 'PreToolUse') return {};
              const d = await decide(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>);
              return {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: d.behavior,
                  permissionDecisionReason: d.behavior === 'deny' ? d.message : undefined,
                },
              };
            },
          ],
        },
      ],
    },
    canUseTool: async (tool, input) => decide(tool, input),
  };
}

/** Claude Code로 작업을 실행하고 마지막 답을 돌려준다. signal이 끊기면 멈춘다. */
export async function runClaude(run: AgentRun, q: typeof query = query): Promise<AgentResult> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  run.signal.addEventListener('abort', onAbort, { once: true });
  if (run.signal.aborted) ctrl.abort();
  let text = '';
  try {
    for await (const m of q({ prompt: userPrompt(run.offer), options: agentOptions(run, ctrl) })) {
      if (m.type === 'assistant' && m.parent_tool_use_id === null) {
        const said = m.message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
        if (said.trim()) text = said;
      }
      if (m.type !== 'result') continue;
      if (m.subtype === 'success' && !m.is_error) return { ok: true, text: m.result || text };
      if (m.subtype === 'success') return { ok: false, error: m.result || 'Claude 실행이 실패했어요.' };
      return { ok: false, error: `Claude 실행이 끝나지 못했어요(${m.subtype}).` };
    }
    return { ok: false, error: 'Claude 실행이 결과 없이 끝났어요.' };
  } catch (e) {
    return { ok: false, error: `Claude 실행 오류: ${(e as Error).message}` };
  } finally {
    run.signal.removeEventListener('abort', onAbort);
  }
}

/** 파일을 다루는 도구와 경로가 들어 있는 입력 칸 */
const P = ['file_path'];
const FILE_TOOLS: Record<string, string[]> = {
  Read: P,
  Write: P,
  Edit: P,
  Glob: ['path', 'pattern'],
  Grep: ['path', 'glob'],
};

/**
 * 도구가 작업 폴더 밖을 다루지 못하게 막는다(서버 runner의 checkPaths와 같은 규칙).
 * 파일 도구는 경로를 실제 경로(심볼릭 링크를 푼 것)로 보고, Bash는 샌드박스가 막는다(바깥 연결은 NETWORK_HOSTS만).
 * 목록에 없는 도구는 거절한다.
 */
export function checkPaths(tool: string, input: Record<string, unknown>, cwd: string): Decision {
  if (tool === 'Bash') return { behavior: 'allow' };
  if (tool === 'SandboxNetworkAccess')
    return NETWORK_HOSTS.includes(String(input.host))
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: `작업자는 ${String(input.host)}에 연결할 수 없어요(패키지 저장소만).` };
  const fields = FILE_TOOLS[tool];
  if (!fields) return { behavior: 'deny', message: `작업자는 ${tool} 도구를 쓸 수 없어요.` };
  const root = realTarget(path.resolve(cwd));
  for (const field of fields) {
    const value = input[field];
    if (typeof value !== 'string' || !value) continue;
    // 파일 도구는 ~(~/, ~\ 포함)를 홈 폴더로 푼다. path.resolve는 ~를 보통 폴더 이름으로 보므로 따로 막는다.
    if (value.startsWith('~'))
      return { behavior: 'deny', message: `~로 시작하는 경로는 쓸 수 없어요(홈 폴더로 풀려요): ${value}` };
    if (field === 'pattern' || field === 'glob') {
      if (path.isAbsolute(value) || value.split(/[\\/]/).includes('..'))
        return { behavior: 'deny', message: `작업 폴더 밖을 가리키는 패턴은 쓸 수 없어요: ${value}` };
      continue;
    }
    const target = realTarget(path.resolve(root, value));
    if (target !== root && !target.startsWith(root + path.sep))
      return { behavior: 'deny', message: `작업 폴더 밖 경로는 쓸 수 없어요: ${value}` };
    // .git 안(훅·설정)을 고치면 작업자 프로그램이 샌드박스 밖에서 부르는 git이 그것을 실행할 수 있다.
    // macOS·Windows 기본 파일 시스템은 대소문자를 가리지 않아 .GIT/config도 같은 파일이므로 대소문자 없이 비교한다.
    const segments = path.relative(root, target).split(path.sep);
    if ((tool === 'Write' || tool === 'Edit') && segments.some((s) => s.toLowerCase() === '.git'))
      return { behavior: 'deny', message: `.git 폴더 안은 고칠 수 없어요: ${value}` };
  }
  return { behavior: 'allow' };
}

/** 있는 경로는 실제 경로로, 아직 없는 경로(새 파일)는 가장 가까운 있는 상위 폴더의 실제 경로 기준으로 푼다. */
function realTarget(p: string, depth = 0): string {
  let cur = p;
  const rest: string[] = [];
  while (true) {
    try {
      return path.join(fs.realpathSync(cur), ...[...rest].reverse());
    } catch {
      const link = fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()
        ? fs.readlinkSync(cur)
        : null;
      if (link !== null) {
        // 대상이 없는 링크는 가리키는 곳을 다시 푼다(링크로 밖에 새 파일을 만들지 못하게). 끝없는 링크는 밖으로 본다.
        if (depth >= 40) return path.parse(p).root;
        const base = path.resolve(fs.realpathSync(path.dirname(cur)), link);
        return realTarget(path.join(base, ...[...rest].reverse()), depth + 1);
      }
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}
