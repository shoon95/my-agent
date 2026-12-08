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

/** 봇 만들기·고치기 폼이 들고 있는 값. tools에는 직접 정한 단계만 있다(나머지는 levelOf가 정한다). */
export type BotDraft = {
  name: string;
  title: string;
  description: string;
  systemPrompt: string;
  model: string;
  tools: Record<string, ToolLevel>;
};
export type BotField = 'name' | 'title' | 'description' | 'systemPrompt' | 'model' | 'tools';
export type BotErrors = Partial<Record<BotField, string>>;

/** 글자 수 상한. 이름·역할은 목록 한 줄에 들어가게, 지침은 길게 쓸 수 있게 잡았다. */
export const LIMITS = { name: 20, title: 20, description: 200, systemPrompt: 4000 } as const;

const count = (s: string) => [...s].length;

/** level이 floor보다 느슨한지 */
export function belowFloor(level: ToolLevel, floor: ToolLevel): boolean {
  return LEVELS.indexOf(level) < LEVELS.indexOf(floor);
}

/** 적지 않은 도구의 단계: 예약 도구는 서버가 기본 단계로 열어 두고, 나머지는 꺼져 있다. */
function implicitLevel(o: ToolOption): ToolLevel {
  return o.name.startsWith('mcp__routines__') ? o.default : 'block';
}

/** 폼에서 이 도구의 지금 단계 */
export function levelOf(d: BotDraft, o: ToolOption): ToolLevel {
  return d.tools[o.name] ?? implicitLevel(o);
}

/** 보낼 도구 목록: 고를 수 있는 도구를 모두 지금 단계로 적는다(서버가 기본으로 여는 도구도 보이는 그대로 맞춘다). */
export function toolsOf(d: BotDraft, options: BotOptions): ToolGrant[] {
  return options.tools.map((o) => ({ name: o.name, level: levelOf(d, o) }));
}

export function draftFromTemplate(t: BotTemplate): BotDraft {
  return { name: t.name, title: t.title, description: t.description, systemPrompt: t.systemPrompt, model: t.model, tools: { ...t.tools } };
}

export function draftFromBot(b: Bot): BotDraft {
  return {
    name: b.name,
    title: b.title,
    description: b.description,
    systemPrompt: b.systemPrompt,
    model: b.model,
    tools: Object.fromEntries(b.tools.map((g) => [g.name, g.level])),
  };
}

function required(errors: BotErrors, field: BotField, value: string, label: string, max: number) {
  if (!value) errors[field] = `${label}을 적어 주세요.`;
  else if (count(value) > max) errors[field] = `${label}은 ${max}자까지예요.`;
}

/**
 * 폼 값을 검사해 서버에 보낼 항목으로 바꾼다. 이름·역할·설명은 꼭 적어야 한다.
 * 지침은 만들 때 비우면 서버가 설명으로 기본 지침을 쓰고, 고칠 때는 비울 수 없다(서버가 빈 값을 무시한다).
 */
export function validateBot(
  d: BotDraft,
  options: BotOptions,
  editing: boolean,
): { ok: true; input: BotInput } | { ok: false; errors: BotErrors } {
  const errors: BotErrors = {};
  const name = d.name.trim();
  const title = d.title.trim();
  const description = d.description.trim();
  const systemPrompt = d.systemPrompt.trim();
  required(errors, 'name', name, '이름', LIMITS.name);
  required(errors, 'title', title, '역할', LIMITS.title);
  required(errors, 'description', description, '설명', LIMITS.description);
  if (editing && !systemPrompt) errors.systemPrompt = '지침을 적어 주세요.';
  else if (count(systemPrompt) > LIMITS.systemPrompt) errors.systemPrompt = `지침은 ${LIMITS.systemPrompt}자까지예요.`;
  if (!d.model || (!editing && !options.models.some((m) => m.id === d.model))) errors.model = '모델을 골라 주세요.';
  const low = options.tools.find((o) => belowFloor(levelOf(d, o), o.floor));
  if (low) errors.tools = `'${low.label}' 도구는 '${LEVEL_LABEL[low.floor]}'보다 느슨하게 둘 수 없어요.`;
  if (Object.keys(errors).length) return { ok: false, errors };
  const input: BotInput = { name, title, description, tools: toolsOf(d, options), model: d.model };
  if (systemPrompt) input.systemPrompt = systemPrompt;
  return { ok: true, input };
}

/** 고칠 때 보낼 항목: 바뀐 것만 */
export function changedFields(base: Bot, input: BotInput, options: BotOptions): Partial<BotInput> {
  const out: Partial<BotInput> = {};
  for (const k of ['name', 'title', 'description', 'model'] as const) if (input[k] !== base[k]) out[k] = input[k];
  if (input.systemPrompt !== undefined && input.systemPrompt !== base.systemPrompt) out.systemPrompt = input.systemPrompt;
  if (JSON.stringify(input.tools) !== JSON.stringify(toolsOf(draftFromBot(base), options))) out.tools = input.tools;
  return out;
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
