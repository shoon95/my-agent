/** 봇 도구 권한 단계: 바로 쓰기, 가벼운 모델 검토, 사용자 승인, 막기 */
export type ToolLevel = 'always' | 'review' | 'ask' | 'block';
export type ToolGrant = { name: string; level: ToolLevel };

/** 승인 요청을 기다리는 시간. 넘으면 거절로 본다. */
export const ASK_TTL_MS = 30 * 60_000;
