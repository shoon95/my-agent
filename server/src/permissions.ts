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

/** 루틴 도구(서버 안 MCP 서버 routines의 도구). 모델에게는 mcp__routines__routine_create처럼 보인다. */
export const ROUTINE_SERVER = 'routines';
export const ROUTINE_TOOLS = {
  list: `mcp__${ROUTINE_SERVER}__routine_list`,
  create: `mcp__${ROUTINE_SERVER}__routine_create`,
  update: `mcp__${ROUTINE_SERVER}__routine_update`,
  delete: `mcp__${ROUTINE_SERVER}__routine_delete`,
} as const;

/** 도구마다 기본 단계와 가장 느슨하게 둘 수 있는 단계(floor) */
export const TOOL_RULES: Record<string, { default: ToolLevel; floor: ToolLevel }> = {
  WebSearch: { default: 'always', floor: 'always' },
  WebFetch: { default: 'always', floor: 'always' },
  Read: { default: 'always', floor: 'always' },
  Glob: { default: 'always', floor: 'always' },
  Grep: { default: 'always', floor: 'always' },
  Write: { default: 'ask', floor: 'review' },
  Edit: { default: 'ask', floor: 'review' },
  // 루틴 보기는 다른 봇 루틴의 지시 앞부분까지 읽어서 review, 만들기·바꾸기·지우기는 매번 승인(ask).
  [ROUTINE_TOOLS.list]: { default: 'review', floor: 'review' },
  [ROUTINE_TOOLS.create]: { default: 'ask', floor: 'ask' },
  [ROUTINE_TOOLS.update]: { default: 'ask', floor: 'ask' },
  [ROUTINE_TOOLS.delete]: { default: 'ask', floor: 'ask' },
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
