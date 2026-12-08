/**
 * 봇마다 도구를 얼마나 믿고 쓰게 할지 정하는 단계.
 * - always: 바로 쓴다.
 * - review: 가벼운 모델이 보고 괜찮으면 쓰고, 애매하면 ask로 넘긴다.
 * - ask: 앱에서 사용자가 승인해야 쓴다.
 * - block: 봇에게 도구를 보여 주지도 않는다.
 */
export type ToolLevel = 'always' | 'review' | 'ask' | 'block';
export type ToolGrant = { name: string; level: ToolLevel };

/** 느슨한 것부터 엄격한 것 순서 */
export const LEVELS: readonly ToolLevel[] = ['always', 'review', 'ask', 'block'];

/** 도구마다 기본 단계와 가장 느슨하게 둘 수 있는 단계(floor) */
export const TOOL_RULES: Record<string, { default: ToolLevel; floor: ToolLevel }> = {
  WebSearch: { default: 'always', floor: 'always' },
  WebFetch: { default: 'always', floor: 'always' },
  Read: { default: 'always', floor: 'always' },
  Glob: { default: 'always', floor: 'always' },
  Grep: { default: 'always', floor: 'always' },
  Write: { default: 'ask', floor: 'review' },
  Edit: { default: 'ask', floor: 'review' },
};

/** ask 승인을 기다리는 시간. 지나면 거절로 본다. */
export const ASK_TTL_MS = 30 * 60_000;

/** 도구 이름들을 기본 단계로 묶는다. */
export function defaultGrants(names: readonly string[]): ToolGrant[] {
  return names.map((name) => ({ name, level: TOOL_RULES[name]?.default ?? 'ask' }));
}

/** level이 floor보다 느슨한지 */
export function belowFloor(name: string, level: ToolLevel): boolean {
  const floor = TOOL_RULES[name]?.floor ?? 'ask';
  return LEVELS.indexOf(level) < LEVELS.indexOf(floor);
}

/** 봇이 볼 수 있는 도구 이름(block 제외) */
export function visibleNames(grants: readonly ToolGrant[]): string[] {
  return grants.filter((g) => g.level !== 'block').map((g) => g.name);
}
