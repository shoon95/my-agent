import type { Bot } from '../bots/api.ts';

/** 서버 기본값('비서')이 아닌, 회원이 정한 비서 이름. 없으면 null. */
export function savedAssistantName(bots: Pick<Bot, 'id' | 'name'>[]): string | null {
  const current = bots.find((b) => b.id === 'assistant')?.name;
  return current && current !== '비서' ? current : null;
}
