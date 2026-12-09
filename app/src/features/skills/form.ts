import type { Skill, SkillInput } from './api';

/** 글자 수 상한(서버 skills/store.ts와 같다) */
export const LIMITS = { name: 40, description: 200, body: 8000 } as const;

export type SkillField = 'name' | 'description' | 'body' | 'bots';
export type SkillErrors = Partial<Record<SkillField, string>>;
/** 편집 화면에 쓰는 값. 글은 입력 그대로 두고 보낼 때 다듬는다. */
export type SkillDraft = { name: string; description: string; body: string; botIds: string[] };

const count = (s: string) => [...s].length;

/** 새 스킬의 처음 값. 봇 화면에서 왔으면 그 봇을 켜 둔다. */
export function emptyDraft(botId?: string): SkillDraft {
  return { name: '', description: '', body: '', botIds: botId ? [botId] : [] };
}

export function draftOf(s: Skill): SkillDraft {
  return { name: s.name, description: s.description, body: s.body, botIds: [...s.botIds] };
}

/** 꼭 적어야 하는 글 하나를 검사한다. 앞뒤 공백을 떼고 글자 수로 센다. */
function check(value: string, empty: string, label: string, max: number): string | null {
  const s = value.trim();
  if (!s) return empty;
  return count(s) > max ? `${label}은 ${max}자까지예요.` : null;
}

/** 보내기 전 검사. 맞으면 다듬은 값(앞뒤 공백 없음, 봇 중복 없음) */
export function validateSkill(d: SkillDraft): { ok: true; input: SkillInput } | { ok: false; errors: SkillErrors } {
  const found: SkillErrors = {};
  const name = check(d.name, '이름을 적어 주세요.', '이름', LIMITS.name);
  const description = check(d.description, '언제 쓰는 방법인지 적어 주세요.', '설명', LIMITS.description);
  const body = check(d.body, '어떻게 할지 적어 주세요.', '방법', LIMITS.body);
  if (name) found.name = name;
  if (description) found.description = description;
  if (body) found.body = body;
  if (Object.keys(found).length) return { ok: false, errors: found };
  return {
    ok: true,
    input: { name: d.name.trim(), description: d.description.trim(), body: d.body.trim(), botIds: [...new Set(d.botIds)] },
  };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/** 고칠 때 보낼 항목: 바뀐 것만. 봇은 순서와 상관없이 같은 봇들이면 그대로로 본다. */
export function changedSkill(base: Skill, input: SkillInput): Partial<SkillInput> {
  const out: Partial<SkillInput> = {};
  for (const k of ['name', 'description', 'body'] as const) if (input[k] !== base[k]) out[k] = input[k];
  if (!sameSet(input.botIds, base.botIds)) out.botIds = input.botIds;
  return out;
}

/** 서버 오류를 화면 문구와 칸으로 */
export function saveError(code: string, message: string): { field: SkillField | null; text: string } {
  if (code === 'name_taken') return { field: 'name', text: '같은 이름의 스킬이 있어요. 이름을 조금 바꿔 주세요.' };
  if (code === 'bad_name') return { field: 'name', text: message };
  if (code === 'bad_description') return { field: 'description', text: message };
  if (code === 'bad_body_text') return { field: 'body', text: message };
  if (code === 'bot_skill_limit' || code === 'unknown_bot' || code === 'bad_bots') return { field: 'bots', text: message };
  return { field: null, text: message };
}

/** 봇 하나를 켜거나 끈 botIds. 이미 그 상태면 같은 목록을 돌려준다. */
export function toggleBot(botIds: string[], botId: string, on: boolean): string[] {
  const has = botIds.includes(botId);
  if (on) return has ? botIds : [...botIds, botId];
  return has ? botIds.filter((id) => id !== botId) : botIds;
}

/** 허브의 스킬 요약: 이 봇에게 켠 스킬 수, 없으면 "없음" */
export function botSkillSummary(skills: { botIds: string[] }[], botId: string): string {
  const on = skills.filter((s) => s.botIds.includes(botId)).length;
  return on ? `${on}개 켜짐` : '없음';
}

/** 스킬 목록 한 줄의 켠 봇 수 */
export function botCountText(n: number): string {
  return n ? `봇 ${n}개` : '켠 봇 없음';
}

/** 봇 스킬 화면 순서: 그 봇에게 켠 스킬을 먼저, 그 안에서는 받은 순서(이름 순) 그대로 */
export function onFirst<T extends { botIds: string[] }>(skills: T[], botId: string): T[] {
  return [...skills.filter((s) => s.botIds.includes(botId)), ...skills.filter((s) => !s.botIds.includes(botId))];
}
