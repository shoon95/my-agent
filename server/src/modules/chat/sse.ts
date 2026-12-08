import type { ChatEvent } from './events.ts';

/**
 * 대화 이벤트를 SSE 이벤트 이름과 데이터로 바꾼다. 이름은 항상 e.type이다.
 * - 대화 요청(POST) 응답: user·done → Message, error → { message }, task → Task, run → Run, approval → Approval,
 *   text·tool → 이벤트 그대로.
 * - 이벤트 채널(ids를 줄 때): { botId, runId, ...type을 뺀 이벤트 필드 }. 방 실행이면 roomId도 맨 위 칸에 붙는다.
 *   예: user·done → { botId, runId, message: Message }, run → { botId, runId, run: Run }, text → { botId, runId, text }.
 */
export function toSse(
  e: ChatEvent,
  ids?: { botId: string; runId: number; roomId?: number },
): { name: string; data: unknown } {
  if (ids) {
    const { type, ...fields } = e;
    return { name: type, data: { ...ids, ...fields } };
  }
  if (e.type === 'user' || e.type === 'done') return { name: e.type, data: e.message };
  if (e.type === 'error') return { name: e.type, data: { message: e.message } };
  if (e.type === 'task') return { name: e.type, data: e.task };
  if (e.type === 'run') return { name: e.type, data: e.run };
  if (e.type === 'approval') return { name: e.type, data: e.approval };
  return { name: e.type, data: e };
}
