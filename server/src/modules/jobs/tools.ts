import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ToolKit } from '../../adapters/claude/runner.ts';
import { AppError } from '../../core/errors.ts';
import { JOB_SERVER, JOB_TOOLS, type ToolGrant, withKitGrants } from '../bots/permissions.ts';
import { DEVELOPER_ID } from '../bots/registry.ts';
import type { Job, Jobs } from './service.ts';

export { JOB_SERVER, JOB_TOOLS };

const NAMES: readonly string[] = Object.values(JOB_TOOLS);
const fullName = (name: string) => `mcp__${JOB_SERVER}__${name}`;
const READ_ONLY =
  '예약 실행 중에는 작업을 맡길 수 없어요. 필요하면 답에 적어 사용자가 대화로 부탁하게 해 주세요.';
const STATUS: Record<Job['status'], string> = {
  queued: '대기',
  running: '진행 중',
  done: '끝남',
  failed: '실패',
  cancelled: '취소',
};

export function isJobTool(name: string): boolean {
  return NAMES.includes(name);
}

/** 작업 도구가 한 실행에서 쓰는 것 */
export type JobToolContext = {
  jobs: Jobs;
  userId: number;
  /** 지금 답하는 봇. 맡은 봇이 부르면 check가 그 봇 id를 입력에 넣는다. */
  botId: string;
  /** 루틴이 보낸 실행이면 true. 보기만 열고 맡기기는 막는다. */
  readOnly: boolean;
};

/** 이 실행에서 열 수 있는 작업 도구 이름 */
export function jobToolNames(readOnly: boolean): string[] {
  return NAMES.filter((n) => !readOnly || n !== JOB_TOOLS.start);
}

/**
 * 작업 도구 호출을 미리 본다(작업 도구가 아니면 undefined). 맡기기는 승인을 묻기 전에 검사하고,
 * 프로젝트 이름·저장소 주소와 맡기는 봇을 입력에 붙여 승인 카드에 그대로 보이게 한다.
 */
export function checkJobCall(
  tool: string,
  input: Record<string, unknown>,
  caller: string,
  ctx: JobToolContext,
): { deny: string } | { input: Record<string, unknown> } | undefined {
  if (!isJobTool(tool)) return undefined;
  if (!jobToolNames(ctx.readOnly).includes(tool)) return { deny: READ_ONLY };
  if (tool !== JOB_TOOLS.start) return { input };
  try {
    const f = ctx.jobs.prepare(ctx.userId, input);
    return {
      input: {
        project: f.project.name,
        projectId: f.project.id,
        repo: f.project.repo,
        title: f.title,
        instruction: f.instruction,
        botId: caller,
      },
    };
  } catch (e) {
    if (e instanceof AppError) return { deny: e.message };
    throw e;
  }
}

/** 모델이 쓰는 작업 도구들. names를 주면 그 도구만(봇 설정에서 막은 도구는 뺀다). */
export function jobTools(ctx: JobToolContext, names = jobToolNames(ctx.readOnly)) {
  const tools = [
    tool(
      'job_start',
      [
        '프로젝트(저장소)의 코드 작업을 사용자의 컴퓨터(작업자)에게 맡긴다. 사용자가 앱에서 승인해야 맡겨진다.',
        '- 작업자는 저장소의 agent/job-<번호> 브랜치에서 일하고, 컴퓨터가 꺼지면 다른 컴퓨터가 이어서 한다.',
        '- 결과(요약, PR 주소)는 끝나면 이 대화에 남는다. 진행은 job_status로 본다.',
        '- instruction은 저장소만 보고 혼자 할 수 있게 완결된 지시로 쓴다. "이 대화", "아까 말한 것" 같은 말은 쓰지 않는다.',
        '- 프로젝트 이름은 job_list로 확인한다.',
      ].join('\n'),
      {
        project: z.string().describe('프로젝트 이름(job_list에서 본 이름)'),
        title: z.string().describe('짧은 제목(80자까지)'),
        instruction: z.string().describe('작업 지시(8000자까지)'),
        botId: z.string().optional().describe('비워 둔다. 서버가 지금 봇으로 채운다.'),
        projectId: z.number().int().optional().describe('비워 둔다. 서버가 채운다.'),
        repo: z.string().optional().describe('비워 둔다. 서버가 채운다.'),
      },
      async (a) =>
        attempt(() => {
          const botId = typeof a.botId === 'string' && a.botId ? a.botId : ctx.botId;
          // 승인 카드에 보인 프로젝트(id)·저장소 주소로만 만든다. 검사를 거치지 않은 호출은 쓰지 않는다.
          if (typeof a.projectId !== 'number' || typeof a.repo !== 'string')
            throw new AppError('forbidden', 'unchecked', '확인을 거치지 않은 작업 맡기기예요.');
          const approved = { projectId: a.projectId, repo: a.repo };
          const job = ctx.jobs.create(ctx.userId, botId, { ...a, project: a.projectId }, approved);
          const where = job.workerId !== null ? '컴퓨터에 보냈어요' : '맡을 컴퓨터가 켜지면 시작해요';
          return `작업 #${job.id}을(를) 맡겼어요(${where}). 브랜치: ${job.branch}`;
        }),
    ),
    tool('job_list', '프로젝트 목록(맡을 컴퓨터 수)과 최근 작업(번호, 상태, 제목)을 본다.', {}, async () =>
      attempt(() => {
        const projects = ctx.jobs.projects(ctx.userId);
        const jobs = ctx.jobs.list(ctx.userId, 20);
        return [
          '프로젝트:',
          ...(projects.length
            ? projects.map((p) => `- ${p.name} (컴퓨터 ${p.workers}대, 지금 받을 수 있는 ${p.available}대)`)
            : ['- 없음. 사용자가 앱에서 프로젝트를 만들어야 해요.']),
          '최근 작업:',
          ...(jobs.length ? jobs.map((j) => `- #${j.id} [${STATUS[j.status]}] ${j.title}`) : ['- 없음']),
        ].join('\n');
      }),
    ),
    tool(
      'job_status',
      '작업 하나의 상태, 진행 메모, 결과(요약, PR 주소, 실패 이유)를 본다.',
      { id: z.number().int().describe('작업 번호(job_list로 확인)') },
      async (a) =>
        attempt(() => {
          const job = Number.isSafeInteger(a.id) ? ctx.jobs.get(ctx.userId, a.id) : undefined;
          if (!job) throw new AppError('not_found', 'not_found', `없는 작업이에요: ${String(a.id)}`);
          return [
            `#${job.id} [${STATUS[job.status]}] ${job.title}`,
            `브랜치: ${job.branch} · 이어받기 ${job.takeovers}번`,
            job.note ? `진행 메모: ${job.note}` : '',
            job.sha ? `마지막 커밋: ${job.sha}` : '',
            job.summary ? `요약: ${job.summary}` : '',
            job.prUrl ? `PR: ${job.prUrl}` : '',
            job.error ? `실패 이유: ${job.error}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        }),
    ),
  ];
  return tools.filter((t) => names.includes(fullName(t.name)));
}

/**
 * runner에 넘길 작업 도구 묶음. 개발자 봇은 설정에 적지 않아도 기본 단계로 열고,
 * 다른 봇은 설정에 적은 것만 연다(하한보다 느슨하면 하한으로 올린다).
 */
export function jobToolKit(ctx: JobToolContext): ToolKit {
  return {
    server: JOB_SERVER,
    owns: isJobTool,
    withDefaults: (grants: readonly ToolGrant[], botId?: string) =>
      withKitGrants(NAMES, grants, (botId ?? ctx.botId) === DEVELOPER_ID),
    openTools: () => jobToolNames(ctx.readOnly),
    check: (tool, input, botId) => checkJobCall(tool, input, botId ?? ctx.botId, ctx),
    build: (names) => createSdkMcpServer({ name: JOB_SERVER, tools: jobTools(ctx, names), alwaysLoad: true }),
    describe: (tool) =>
      tool === JOB_TOOLS.start
        ? '작업 맡기기: 이 프로젝트에 붙은 컴퓨터가 지시대로 저장소 코드를 고치고 작업 브랜치에 push해요.'
        : '',
  };
}

/** 검사 오류(AppError)는 모델이 고쳐서 다시 하도록 도구 오류 글로 돌려준다. */
function attempt(fn: () => string) {
  const out = (text: string, isError?: true) => ({ content: [{ type: 'text' as const, text }], isError });
  try {
    return out(fn());
  } catch (e) {
    if (e instanceof AppError) return out(e.message, true);
    throw e;
  }
}
