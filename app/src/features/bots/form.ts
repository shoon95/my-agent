import type { Bot, BotInput, BotOptions, ToolGrant, ToolLevel, ToolOption } from './api';
import type { BotTemplate } from './templates';

/** 느슨한 것부터 엄격한 것 순서 */
export const LEVELS: readonly ToolLevel[] = ['always', 'review', 'ask', 'block'];
export const LEVEL_LABEL: Record<ToolLevel, string> = { always: '바로', review: '확인 후', ask: '내 승인', block: '끔' };
export const LEVEL_HINT: Record<ToolLevel, string> = {
  always: '묻지 않고 바로 써요.',
  review: '가벼운 모델이 살펴보고, 애매하면 내 승인을 받아요.',
  ask: '쓸 때마다 앱에서 내가 승인해야 써요.',
  block: '이 도구를 쓰지 않아요.',
};

export type BotField = 'name' | 'title' | 'description' | 'systemPrompt' | 'model' | 'tools';
export type BotErrors = Partial<Record<BotField, string | null>>;

/** 글자 수 상한. 이름·역할은 목록 한 줄에 들어가게, 지침은 길게 쓸 수 있게 잡았다. */
export const LIMITS = { name: 20, title: 20, description: 200, systemPrompt: 4000 } as const;

const count = (s: string) => [...s].length;

/** 꼭 적어야 하는 글 하나를 검사한다. 오류 문구 또는 null */
export function checkText(value: string, label: string, max: number): string | null {
  const s = value.trim();
  if (!s) return `${label}을 적어 주세요.`;
  return count(s) > max ? `${label}은 ${max}자까지예요.` : null;
}

/** level이 floor보다 느슨한지 */
export function belowFloor(level: ToolLevel, floor: ToolLevel): boolean {
  return LEVELS.indexOf(level) < LEVELS.indexOf(floor);
}

/** 고를 수 있는 도구마다의 단계 */
export type Levels = Record<string, ToolLevel>;

/** 서버가 적지 않아도 기본 단계로 열어 두는 도구(예약·스킬·봇 브라우저·묻기)의 이름 앞부분 */
const OPEN_BY_DEFAULT = ['mcp__routines__', 'mcp__skills__', 'mcp__browser__', 'mcp__asks__'];

/** 적지 않은 도구의 단계: 서버가 기본으로 여는 도구는 기본 단계, 나머지는 꺼져 있다. */
function implicitLevel(o: ToolOption, botId?: string): ToolLevel {
  if (o.defaultFor !== undefined) return o.defaultFor === 'all' || (botId && o.defaultFor.includes(botId)) ? o.default : 'block';
  // defaultFor를 아직 주지 않는 서버와도 같은 권한을 표시한다.
  if (o.name.startsWith('mcp__jobs__')) return botId === 'developer' ? o.default : 'block';
  return OPEN_BY_DEFAULT.some((p) => o.name.startsWith(p)) ? o.default : 'block';
}
const levelIn = (levels: Levels, o: ToolOption) => levels[o.name] ?? implicitLevel(o);

/** 봇에 적힌 도구 단계를 고를 수 있는 도구 전체로 펼친다. */
export function levelsOf(tools: ToolGrant[], options: BotOptions, botId?: string): Levels {
  const set = new Map(tools.map((g) => [g.name, g.level]));
  return Object.fromEntries(options.tools.map((o) => [o.name, set.get(o.name) ?? implicitLevel(o, botId)]));
}

/**
 * 보낼 도구 목록: 고를 수 있는 도구를 모두 지금 단계로 적는다(서버가 기본으로 여는 도구도 보이는 그대로 맞춘다).
 * 서버는 목록을 통째로 바꾸므로, base에 적힌 그 밖의 도구(연결 도구 mcp__c…)는 그대로 붙여 지우지 않는다.
 */
export function grantsOf(levels: Levels, options: BotOptions, base: ToolGrant[] = []): ToolGrant[] {
  const names = new Set(options.tools.map((o) => o.name));
  return [...options.tools.map((o) => ({ name: o.name, level: levelIn(levels, o) })), ...base.filter((g) => !names.has(g.name))];
}

/** 도구를 정하는 방식 */
export type ToolMode = 'default' | 'readonly' | 'custom';
export const MODES: readonly { mode: ToolMode; label: string; summary: string }[] = [
  { mode: 'default', label: '기본 (추천)', summary: '읽기는 바로, 바꾸거나 보내는 일은 확인을 받아요.' },
  { mode: 'readonly', label: '읽기만', summary: '켜 둔 찾기·읽기 도구만 써요. 바꾸거나 보내는 도구는 꺼요.' },
  { mode: 'custom', label: '도구마다 정하기', summary: '도구마다 바로·확인 후·내 승인·끔을 골라요.' },
];
export const MODE_SHORT: Record<ToolMode, string> = { default: '기본', readonly: '읽기만', custom: '도구마다' };

/**
 * 방식을 적용한 단계. 읽기 도구(floor '바로')는 어느 방식이든 켜 둔 것만 기본 단계로 두고, 꺼 둔 것은 새로 켜지 않는다.
 * 기본: 바꾸거나 보내는 도구(floor가 '바로'가 아닌 도구)를 기본 단계(확인 후·내 승인)로 켠다. 그래서 읽기만에서 돌아올 수 있다.
 * 읽기만: 바꾸거나 보내는 도구를 끈다. 어느 도구도 새로 켜지 않으므로 권한이 넓어지지 않는다.
 * 도구마다: 그대로 둔다. 기본 단계는 floor 이상이라 어느 방식이든 floor를 어기지 않는다.
 */
export function applyMode(levels: Levels, options: BotOptions, mode: ToolMode): Levels {
  if (mode === 'custom') return { ...levels };
  return Object.fromEntries(
    options.tools.map((o): [string, ToolLevel] => {
      if (o.floor === 'always') return [o.name, levelIn(levels, o) === 'block' ? 'block' : o.default];
      return [o.name, mode === 'readonly' ? 'block' : o.default];
    }),
  );
}

/** 지금 단계가 어느 방식과 같은지. 읽기만이 기본보다 좁은 조건이라 먼저 본다. 둘 다 아니면 도구마다. */
export function toolMode(levels: Levels, options: BotOptions): ToolMode {
  const same = (x: Levels) => options.tools.every((o) => x[o.name] === levelIn(levels, o));
  if (same(applyMode(levels, options, 'readonly'))) return 'readonly';
  return same(applyMode(levels, options, 'default')) ? 'default' : 'custom';
}

/** floor보다 느슨한 도구가 있으면 그 까닭 */
export function toolsError(levels: Levels, options: BotOptions): string | null {
  const low = options.tools.find((o) => belowFloor(levelIn(levels, o), o.floor));
  return low ? `'${low.label}' 도구는 '${LEVEL_LABEL[low.floor]}'보다 느슨하게 둘 수 없어요.` : null;
}

/** 쓰는(끔이 아닌) 도구 이름과 단계. 예: "웹 검색 바로" */
export function usedTools(levels: Levels, options: BotOptions): string[] {
  return options.tools.filter((o) => levelIn(levels, o) !== 'block').map((o) => `${o.label} ${LEVEL_LABEL[levelIn(levels, o)]}`);
}

export function modelLabel(model: string, options: BotOptions): string {
  return options.models.find((m) => m.id === model)?.label ?? model;
}

/** 허브의 예약 요약: 켜진 개수, 모두 꺼졌으면 개수와 꺼짐, 없으면 "없음" */
export function routineSummary(routines: { enabled: boolean }[]): string {
  const on = routines.filter((r) => r.enabled).length;
  if (on) return `${on}개 켜짐`;
  return routines.length ? `${routines.length}개 꺼짐` : '없음';
}

/** 고칠 때 보낼 항목: 준 항목 가운데 바뀐 것만 */
export function changedFields(base: Bot, patch: Partial<BotInput>, options: BotOptions): Partial<BotInput> {
  const out: Partial<BotInput> = {};
  for (const k of ['name', 'title', 'description', 'systemPrompt', 'model'] as const)
    if (patch[k] !== undefined && patch[k] !== base[k]) out[k] = patch[k];
  if (patch.tools) {
    const before = levelsOf(base.tools, options, base.id);
    // 전체 교체이므로 기존 명시값과 연결 도구는 남기고, 건드리지 않은 서버 기본값은 적지 않는다.
    const explicit = new Set(base.tools.map((g) => g.name));
    const changed = (g: ToolGrant) => g.name in before && before[g.name] !== g.level;
    if (patch.tools.some(changed)) out.tools = patch.tools.filter((g) => explicit.has(g.name) || changed(g));
  }
  return out;
}

/** 새 봇에 보낼 항목: 고른 템플릿 그대로에 이름만 받는다. 이름을 비우면 템플릿 이름을 쓴다. */
export function newBotInput(t: BotTemplate, name: string): { ok: true; input: BotInput } | { ok: false; error: string } {
  const n = name.trim() || t.name;
  if (count(n) > LIMITS.name) return { ok: false, error: `이름은 ${LIMITS.name}자까지예요.` };
  const tools = Object.entries(t.tools).map(([tool, level]) => ({ name: tool, level }));
  return { ok: true, input: { name: n, title: t.title, description: t.description, systemPrompt: t.systemPrompt, model: t.model, tools } };
}

/** 서버 오류를 화면 문구와 칸으로. 같은 이름에서 나온 id가 겹치면(409 exists) 이름 칸에 붙인다. */
export function saveError(code: string, message: string): { field: BotField | null; text: string } {
  if (code === 'exists') return { field: 'name', text: '같은 이름의 봇이 있어요. 이름을 조금 바꿔 주세요.' };
  if (code === 'below_floor' || code === 'bad_tools') return { field: 'tools', text: message };
  return { field: null, text: message };
}

/** 복제할 때 처음 채울 이름: "<이름> 사본"(길면 앞 이름을 줄인다) */
export function cloneName(name: string): string {
  return `${[...name.trim()].slice(0, LIMITS.name - 3).join('')} 사본`;
}

export function validateCloneName(name: string): string | null {
  const s = name.trim();
  if (!s) return '새 봇 이름을 적어 주세요.';
  return count(s) > LIMITS.name ? `이름은 ${LIMITS.name}자까지예요.` : null;
}

/** 복제한 봇 화면 위에 보이는 안내 */
export function cloneNotice(routinesCopied: number): string {
  const routines = routinesCopied > 0 ? ` 예약 ${routinesCopied}개는 꺼진 채로 옮겼어요.` : '';
  return `복제했어요.${routines} 대화와 기억은 옮기지 않았어요.`;
}
