import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { HttpError } from './http.ts';
import type { Routine, RoutineStore } from './routines.ts';
import { localTimeToMs, type Schedule } from './schedule.ts';

/** 루틴 도구를 담은 MCP 서버 이름. 모델에게는 mcp__routines__routine_create처럼 보인다. */
export const ROUTINE_SERVER = 'routines';
const fullName = (name: string) => `mcp__${ROUTINE_SERVER}__${name}`;
export const ROUTINE_TOOLS = {
  list: fullName('routine_list'),
  create: fullName('routine_create'),
  update: fullName('routine_update'),
  delete: fullName('routine_delete'),
} as const;

/** 루틴 도구의 단계. 봇 도구 설정과 상관없이 고정이다: 보기는 바로, 만들기·바꾸기·지우기는 매번 사용자 승인. */
const LEVELS: Record<string, 'always' | 'ask'> = {
  [ROUTINE_TOOLS.list]: 'always',
  [ROUTINE_TOOLS.create]: 'ask',
  [ROUTINE_TOOLS.update]: 'ask',
  [ROUTINE_TOOLS.delete]: 'ask',
};

const READ_ONLY =
  '예약 실행 중에는 루틴을 만들거나 바꾸거나 지울 수 없어요. 필요하면 답에 적어 사용자가 대화로 부탁하게 해 주세요.';

/** 루틴 도구가 한 실행에서 쓰는 것. 회원마다 따로 만든 RoutineStore만 다룬다. */
export type RoutineToolContext = {
  store: RoutineStore;
  /** 이 회원에게 있는 봇인지 */
  hasBot: (id: string) => boolean;
  /** 지금 답하는 봇. 만들 때 botId가 없으면 이 봇(맡은 봇이 부르면 그 봇)이 맡는다. */
  botId: string;
  timeZone: string;
  /** 루틴이 보낸 실행이면 true. 루틴이 루틴을 만들면 끝없이 늘 수 있어서 보기만 허용한다. */
  readOnly: boolean;
};

/** 봇에게 보여 줄 루틴 도구 이름 */
export function routineToolNames(readOnly: boolean): string[] {
  return Object.keys(LEVELS).filter((name) => !readOnly || LEVELS[name] === 'always');
}

export type RoutineCheck = { deny: string } | { level: 'always' | 'ask'; input: Record<string, unknown> };

/**
 * 루틴 도구 호출을 미리 본다(루틴 도구가 아니면 undefined). 단계는 고정이고, 예약 실행에서는 보기만 된다.
 * 만들기에 botId가 없으면 부른 봇으로 채워서 승인 카드에 어느 봇의 루틴인지 보이게 한다.
 */
export function checkRoutineCall(
  tool: string,
  input: Record<string, unknown>,
  caller: string,
  readOnly: boolean,
): RoutineCheck | undefined {
  const level = LEVELS[tool];
  if (!level) return undefined;
  if (readOnly && level !== 'always') return { deny: READ_ONLY };
  if (tool === ROUTINE_TOOLS.create && (input.botId === undefined || input.botId === ''))
    return { level, input: { ...input, botId: caller } };
  return { level, input };
}

const WHEN = "그 시간대의 날짜·시각 'YYYY-MM-DDTHH:MM'";
// 자세한 검사(시각 형식, 간격 범위, 글자 수)는 RoutineStore가 한국어 오류로 한다. 여기서는 모양만 정한다.
const SCHEDULE = z
  .object({
    kind: z.enum(['once', 'daily', 'weekly', 'interval']),
    at: z.string().optional().describe(`once: 한 번 돌 때. ${WHEN}`),
    time: z.string().optional().describe("daily·weekly: 'HH:MM'(24시간)"),
    days: z.array(z.number().int()).optional().describe('weekly: 요일. 0=일 1=월 2=화 3=수 4=목 5=금 6=토'),
    minutes: z.number().int().optional().describe('interval: 몇 분마다(15~10080)'),
  })
  .describe('언제 돌지. kind마다 필요한 항목만 넣는다.');
const FIELDS = {
  name: z.string().describe('짧은 이름(40자까지). 예: 아침 기사 정리'),
  instruction: z
    .string()
    .describe('때가 되면 봇에게 보낼 지시(2000자까지). 이 대화 없이 읽어도 할 수 있게 완결된 문장으로 쓴다.'),
  schedule: SCHEDULE,
  quiet: z.boolean().optional().describe('true면 알릴 새 내용이 없을 때 아무것도 남기지 않는다.'),
  endAt: z
    .string()
    .nullable()
    .optional()
    .describe(`이 때가 지나면 더는 돌지 않는다. ${WHEN}. null이면 끝 없음`),
};
const ID = z.number().int().describe('루틴 번호(routine_list로 확인)');
const SCHEDULE_HELP = [
  '- 시각은 모두 <맥락>의 지금 시각에 적힌 서버 시간대 기준 벽시계 시각이다.',
  `- schedule: 한 번 {"kind":"once","at":"2026-12-25T09:00"}, 매일 {"kind":"daily","time":"07:00"},`,
  '  매주 {"kind":"weekly","days":[1,3,5],"time":"07:00"} (0=일 … 6=토), 간격 {"kind":"interval","minutes":60} (15~10080분).',
].join('\n');

/** 모델이 쓰는 루틴 도구들. 예약 실행(readOnly)에서는 보기만 준다. */
export function routineTools(ctx: RoutineToolContext) {
  const tools = [
    tool(
      'routine_list',
      '사용자의 루틴 목록(번호, 봇, 일정, 켜짐, 다음 실행)을 본다. botId를 주면 그 봇의 루틴만 본다.',
      { botId: z.string().optional() },
      async (a) =>
        attempt(() => {
          const list = ctx.store.list(optionalBot(ctx, a.botId));
          if (!list.length) return '루틴이 없어요.';
          return list
            .map((r) => `${routineLine(r, ctx.timeZone)}\n  지시: ${clip(r.instruction, 100)}`)
            .join('\n');
        }),
    ),
    tool(
      'routine_create',
      [
        '정해 둔 때마다 봇에게 지시를 자동으로 보내는 루틴을 만든다. 사용자가 앱에서 승인해야 저장된다.',
        SCHEDULE_HELP,
        '- instruction은 나중에 혼자 읽고 할 수 있는 완결된 지시로 쓴다. "이 대화", "아까 말한 것" 같은 말은 쓰지 않는다.',
        '- "새 소식 있을 때만 알려 줘"처럼 알릴 것이 없으면 조용히 있어야 하는 부탁이면 quiet=true.',
        '- botId를 비우면 지금 이 봇이 맡는다.',
      ].join('\n'),
      { ...FIELDS, botId: z.string().optional().describe('루틴을 맡을 봇 id. 비우면 지금 봇') },
      async (a) =>
        attempt(() => {
          const botId = optionalBot(ctx, a.botId) ?? ctx.botId;
          const r = ctx.store.create(botId, fields(a, ctx.timeZone));
          return `루틴을 만들었어요.\n${routineLine(r, ctx.timeZone)}`;
        }),
    ),
    tool(
      'routine_update',
      [
        '루틴에서 준 항목만 바꾼다. 사용자가 앱에서 승인해야 바뀐다. id는 routine_list로 확인한다.',
        'enabled=false로 잠시 끄고 true로 다시 켠다.',
        SCHEDULE_HELP,
      ].join('\n'),
      {
        id: ID,
        name: FIELDS.name.optional(),
        instruction: FIELDS.instruction.optional(),
        schedule: SCHEDULE.optional(),
        quiet: FIELDS.quiet,
        endAt: FIELDS.endAt,
        enabled: z.boolean().optional().describe('켜기(true)·끄기(false)'),
      },
      async (a) =>
        attempt(() => {
          const r = ctx.store.update(routineId(a.id), fields(a, ctx.timeZone));
          return `루틴을 바꿨어요.\n${routineLine(r, ctx.timeZone)}`;
        }),
    ),
    tool(
      'routine_delete',
      '루틴을 지운다. 사용자가 앱에서 승인해야 지워진다. id는 routine_list로 확인한다.',
      { id: ID },
      async (a) =>
        attempt(() => {
          const id = routineId(a.id);
          const r = ctx.store.get(id);
          if (!r || !ctx.store.remove(id)) throw new HttpError(404, 'not_found', '없는 루틴이에요.');
          return `루틴 #${id} ${r.name}을(를) 지웠어요.`;
        }),
    ),
  ];
  return tools.filter((t) => routineToolNames(ctx.readOnly).includes(fullName(t.name)));
}

/** 한 실행에 넘길 루틴 MCP 서버. 실행마다 회원 저장소·봇이 달라서 매번 새로 만든다. */
export function routineServer(ctx: RoutineToolContext) {
  // 도구 검색 뒤로 미루지 않고 항상 보여 준다.
  return createSdkMcpServer({ name: ROUTINE_SERVER, tools: routineTools(ctx), alwaysLoad: true });
}

/** 검사 오류(HttpError)는 모델이 고쳐서 다시 하도록 도구 오류 글로 돌려준다. */
function attempt(fn: () => string) {
  const out = (text: string, isError?: true) => ({ content: [{ type: 'text' as const, text }], isError });
  try {
    return out(fn());
  } catch (e) {
    if (e instanceof HttpError) return out(e.message, true);
    throw e;
  }
}

function optionalBot(ctx: RoutineToolContext, v: unknown): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || !ctx.hasBot(v))
    throw new HttpError(400, 'bad_bot', `없는 봇이에요: ${String(v)}`);
  return v;
}

function routineId(v: unknown): number {
  if (!Number.isSafeInteger(v))
    throw new HttpError(400, 'bad_id', 'id는 routine_list에서 본 루틴 번호(정수)예요.');
  return v as number;
}

/** 저장소에 넘길 항목. 'YYYY-MM-DDTHH:MM'으로 받은 at·endAt은 서버 시간대 기준 밀리초로 바꾼다. */
function fields(a: object, timeZone: string): Record<string, unknown> {
  const { id: _id, botId: _bot, ...f } = a as Record<string, unknown>;
  const ms = (v: unknown, label: string) => {
    if (typeof v !== 'string') return v;
    const t = localTimeToMs(v, timeZone);
    if (t === null) throw new HttpError(400, 'bad_time', `${label}은(는) 'YYYY-MM-DDTHH:MM' 형식이에요.`);
    return t;
  };
  if (f.endAt !== undefined) f.endAt = ms(f.endAt, '끝나는 때(endAt)');
  const s = f.schedule;
  if (s && typeof s === 'object' && !Array.isArray(s) && 'at' in s)
    f.schedule = { ...s, at: ms((s as { at: unknown }).at, '한 번 실행할 때(at)') };
  return f;
}

const DAYS = '일월화수목금토';

function when(s: Schedule, timeZone: string): string {
  if (s.kind === 'once') return `한 번 ${localTime(s.at, timeZone)}`;
  if (s.kind === 'daily') return `매일 ${s.time}`;
  if (s.kind === 'weekly') return `매주 ${s.days.map((d) => DAYS[d]).join('·')} ${s.time}`;
  return `${s.minutes}분마다`;
}

/** 모델과 사용자가 읽을 루틴 한 줄 */
export function routineLine(r: Routine, timeZone: string): string {
  return [
    `#${r.id} ${r.name} (봇: ${r.botId})`,
    when(r.schedule, timeZone),
    r.enabled ? '켜짐' : '꺼짐',
    r.quiet ? '조용히' : '',
    r.endAt !== null ? `${localTime(r.endAt, timeZone)}까지` : '',
    `다음 실행: ${r.nextRunAt !== null ? localTime(r.nextRunAt, timeZone) : '없음'}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function localTime(ms: number, timeZone: string): string {
  return new Date(ms).toLocaleString('ko-KR', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
}

function clip(s: string, max: number): string {
  const chars = [...s.replace(/\s+/g, ' ')];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}
