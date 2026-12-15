import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ToolKit } from '../../adapters/claude/runner.ts';
import { AppError } from '../../core/errors.ts';
import { localTimeToMs } from '../../core/time.ts';
import { ROUTINE_SERVER, ROUTINE_TOOLS, type ToolGrant, withKitGrants } from '../bots/permissions.ts';
import type { Schedule } from './schedule.ts';
import type { Routine, RoutineStore } from './store.ts';

export { ROUTINE_SERVER, ROUTINE_TOOLS };

const fullName = (name: string) => `mcp__${ROUTINE_SERVER}__${name}`;
const REVISIT = fullName('routine_revisit');
const NAMES: readonly string[] = Object.values(ROUTINE_TOOLS);

export function isRoutineTool(name: string): boolean {
  return NAMES.includes(name);
}

/**
 * 봇 도구 설정에 루틴 도구 단계를 채운다. 적지 않은 루틴 도구는 기본 단계(=하한)로 열고,
 * 적은 것은 그 단계를 쓰되 하한(지우기 ask, 나머지 review)보다 느슨하면 하한으로 올린다. block이면 막힌다.
 */
export function withRoutineGrants(grants: readonly ToolGrant[]): ToolGrant[] {
  return withKitGrants(NAMES, grants);
}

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
  /** 비서와의 개인 대화에만 연결한다. */
  revisit?: (at: number, topic: string) => boolean;
};

/** 봇에게 보여 줄 수 있는 루틴 도구 이름. 예약 실행(readOnly)이면 보기만. */
export function routineToolNames(readOnly: boolean): string[] {
  return NAMES.filter((name) => !readOnly || name === ROUTINE_TOOLS.list);
}

export type RoutineCheck = { deny: string } | { input: Record<string, unknown> };

/**
 * 루틴 도구 호출을 미리 본다(루틴 도구가 아니면 undefined). 단계는 봇 도구 설정(withRoutineGrants)이 정하고,
 * 여기서는 예약 실행에서 보기만 되게 막는다. 만들기에 botId가 없으면 부른 봇으로 채워서 승인 카드에 어느 봇의 루틴인지 보이게 한다.
 */
export function checkRoutineCall(
  tool: string,
  input: Record<string, unknown>,
  caller: string,
  readOnly: boolean,
): RoutineCheck | undefined {
  if (!isRoutineTool(tool)) return undefined;
  if (!routineToolNames(readOnly).includes(tool)) return { deny: READ_ONLY };
  if (tool === ROUTINE_TOOLS.create && (input.botId === undefined || input.botId === ''))
    return { input: { ...input, botId: caller } };
  return { input };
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

/** 모델이 쓰는 루틴 도구들. 예약 실행(readOnly)에서는 보기만 준다. names를 주면 그 도구만(봇 설정에서 모두 막은 도구는 뺀다). */
export function routineTools(ctx: RoutineToolContext, names = openNames(ctx)) {
  const tools = [
    tool(
      'routine_revisit',
      '비서가 15분~30일 뒤 한 번 다시 판단할 주제만 남긴다. 실행이나 알림을 보장하지 않는다. 사용자가 시각을 정해 요청한 실행은 routine_create를 쓴다.',
      {
        at: z.string().describe(WHEN),
        topic: z.string().max(100).describe('다시 살펴볼 주제. 명령·비밀은 쓰지 않는다.'),
      },
      async ({ at, topic }) =>
        attempt(() => {
          const time = localTimeToMs(at, ctx.timeZone);
          if (time === null || !ctx.revisit?.(time, topic))
            throw new AppError(
              'invalid',
              'bad_revisit',
              '15분~30일 뒤, 서로 다른 주제 10개까지만 다시 볼 수 있어요.',
            );
          return '비서가 그때 다시 살펴볼게요.';
        }),
    ),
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
    // 웹훅 루틴은 만들지 않는다(필드에 trigger가 없다). 만들 때 서명 비밀을 한 번 보여 줘야 하는데 모델에게 보이면 안 되므로
    // 웹훅은 앱(회원 API)에서만 만든다. 이미 있는 웹훅 루틴의 이름·지시·켜기는 routine_update로 바꿀 수 있다.
    tool(
      'routine_create',
      [
        '정해 둔 때마다 봇에게 지시를 자동으로 보내는 루틴을 만든다. 가벼운 모델이 먼저 보고 애매하면 사용자 승인을 받는다.',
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
        '루틴에서 준 항목만 바꾼다. 가벼운 모델이 먼저 보고 애매하면 사용자 승인을 받는다. id는 routine_list로 확인한다.',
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
        current: z
          .object({ name: z.string(), instruction: z.string(), botId: z.string(), enabled: z.boolean() })
          .optional()
          .describe('넣지 않는다. 서버가 검토용으로 지금 예약을 채운다.'),
      },
      async (a) =>
        attempt(() => {
          // 검토·승인한 뒤 실행 전에 예약이 바뀌었으면, 본 것과 다른 예약을 바꾸지 않도록 멈춘다.
          const now = ctx.store.get(routineId(a.id));
          const seen = a.current;
          if (
            seen &&
            now &&
            (seen.name !== now.name ||
              seen.instruction !== now.instruction ||
              seen.botId !== now.botId ||
              seen.enabled !== now.enabled)
          )
            throw new AppError(
              'conflict',
              'changed',
              '확인하는 사이 예약이 바뀌었어요. routine_list로 다시 보고 해 주세요.',
            );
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
          if (!r || !ctx.store.remove(id)) throw new AppError('not_found', 'not_found', '없는 루틴이에요.');
          return `루틴 #${id} ${r.name}을(를) 지웠어요.`;
        }),
    ),
  ];
  const shown = openNames(ctx).filter((n) => names.includes(n));
  return tools.filter((t) => shown.includes(fullName(t.name)));
}

function openNames(ctx: RoutineToolContext): string[] {
  const names = routineToolNames(ctx.readOnly);
  if (ctx.revisit && !ctx.readOnly && ctx.botId === 'assistant') names.push(REVISIT);
  return names;
}

/** 한 실행에 넘길 루틴 MCP 서버. 실행마다 회원 저장소·봇이 달라서 매번 새로 만든다. */
export function routineServer(ctx: RoutineToolContext, names?: string[]) {
  // 도구 검색 뒤로 미루지 않고 항상 보여 준다.
  return createSdkMcpServer({ name: ROUTINE_SERVER, tools: routineTools(ctx, names), alwaysLoad: true });
}

/** runner에 넘길 루틴 도구 묶음. 만들기에 botId가 없으면 부른 봇(맡은 봇이 아니면 ctx.botId)으로 채운다. */
export function routineToolKit(ctx: RoutineToolContext): ToolKit {
  return {
    server: ROUTINE_SERVER,
    owns: (name) => name === REVISIT || isRoutineTool(name),
    withDefaults: (grants, botId) => {
      const levels = withRoutineGrants(grants);
      // 다시 보기는 예약 만들기의 설정과 하한을 그대로 따르고 위임받은 봇에게는 열지 않는다.
      const create = levels.find((g) => g.name === ROUTINE_TOOLS.create);
      if (create && botId === undefined && openNames(ctx).includes(REVISIT))
        levels.push({ name: REVISIT, level: create.level });
      return levels;
    },
    openTools: () => openNames(ctx),
    check: (tool, input, botId) => {
      if (tool === REVISIT)
        return botId === undefined && openNames(ctx).includes(REVISIT)
          ? { input }
          : { deny: '다시 보기는 비서와의 개인 대화에서만 쓸 수 있어요.' };
      return withCurrent(ctx, checkRoutineCall(tool, input, botId ?? ctx.botId, ctx.readOnly), tool);
    },
    build: (names) => routineServer(ctx, names),
    reviewHint: (tool) =>
      tool === ROUTINE_TOOLS.create || tool === ROUTINE_TOOLS.update ? ROUTINE_REVIEW_HINT : undefined,
  };
}

/**
 * 예약 만들기·고치기의 검토 기준(사용자 결정 2026-12-11: 예약은 끄고 지울 수 있어 평범한 것은 묻지 않는다).
 * 예약이 돌 때 쓰는 도구는 그때 다시 자기 단계대로 확인을 거친다.
 */
export const ROUTINE_REVIEW_HINT =
  '예약은 사용자가 언제든 끄거나 지울 수 있고, 예약이 돌 때 쓰는 도구는 그때 따로 승인을 거친다. ' +
  '사용자에게 알려 주기·정리해 주기·찾아보기·확인하기처럼 사용자 자신을 위한 예약이면 ALLOW. ' +
  '남에게 보내기·게시·구매·결제·삭제를 시키는 예약이면 ASK.';

/**
 * 고치기는 바꿀 항목만 받아서, 다시 켜기처럼 지시를 그대로 두는 변경은 검토 모델과 승인 카드가 무엇이 돌지 알 수 없다.
 * 그래서 지금 저장된 예약(이름·지시·봇·켜짐)을 current로 입력에 붙여 함께 보인다. 도구는 current를 읽지 않는다.
 */
function withCurrent(ctx: RoutineToolContext, checked: RoutineCheck | undefined, tool: string) {
  if (tool !== ROUTINE_TOOLS.update || !checked || 'deny' in checked) return checked;
  const id = checked.input.id;
  // 번호가 정수가 아니면 도구가 "번호(정수)예요"로 안내하게 그대로 둔다.
  if (!Number.isSafeInteger(id)) return checked;
  const r = ctx.store.get(id as number);
  // 검토 때 없는 예약이면 검토할 것이 없으니 거절한다(그사이 그 번호로 새 예약이 생겨도 모르고 바꾸지 않게).
  if (!r) return { deny: '없는 루틴이에요. routine_list로 번호를 확인해 주세요.' };
  const { current: _, ...rest } = checked.input;
  return {
    input: {
      ...rest,
      current: { name: r.name, instruction: r.instruction, botId: r.botId, enabled: r.enabled },
    },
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

function optionalBot(ctx: RoutineToolContext, v: unknown): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || !ctx.hasBot(v))
    throw new AppError('invalid', 'bad_bot', `없는 봇이에요: ${String(v)}`);
  return v;
}

function routineId(v: unknown): number {
  if (!Number.isSafeInteger(v))
    throw new AppError('invalid', 'bad_id', 'id는 routine_list에서 본 루틴 번호(정수)예요.');
  return v as number;
}

/** 저장소에 넘길 항목. 'YYYY-MM-DDTHH:MM'으로 받은 at·endAt은 서버 시간대 기준 밀리초로 바꾼다. */
function fields(a: object, timeZone: string): Record<string, unknown> {
  // trigger·filter는 스키마에 없지만 혹시 들어와도 버린다(봇은 웹훅 루틴을 만들거나 일정 루틴과 바꾸지 못한다).
  const { id: _id, botId: _bot, trigger: _t, filter: _f, ...f } = a as Record<string, unknown>;
  // 빠졌거나 문자열이 아니어도 같은 안내를 준다(저장소의 '밀리초 정수' 오류를 보고 숫자로 다시 넣지 않게).
  const ms = (v: unknown, label: string) => {
    const t = typeof v === 'string' ? localTimeToMs(v, timeZone) : null;
    if (t === null)
      throw new AppError('invalid', 'bad_time', `${label}은(는) 'YYYY-MM-DDTHH:MM' 형식이에요.`);
    return t;
  };
  if (typeof f.endAt === 'string') f.endAt = ms(f.endAt, '끝나는 때(endAt)');
  const s = f.schedule as { kind?: unknown; at?: unknown } | undefined;
  if (s && typeof s === 'object' && !Array.isArray(s) && (s.kind === 'once' || s.at !== undefined))
    f.schedule = { ...s, at: ms(s.at, '한 번 실행할 때(at)') };
  return f;
}

const DAYS = '일월화수목금토';

function when(s: Schedule | null, timeZone: string): string {
  if (!s) return '웹훅을 받을 때';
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
    r.kind === 'check' ? '알릴 게 있을 때만' : '',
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
