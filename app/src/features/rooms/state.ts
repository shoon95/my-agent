import type { Run } from '../chat/api';
import type { Room, RoomMessage } from './api';

// 화면은 api를 직접 가져오지 않으므로 타입은 여기서 내보낸다.
export type { Room, RoomMessage };

/** 한 번에 읽는 방 메시지 수 */
export const PAGE = 50;

/** 방 메시지를 seq로 합친다. REST와 이벤트로 같은 메시지가 두 번 와도 한 번만 남고 seq 순서가 된다. */
export function mergeMessages(a: RoomMessage[], b: RoomMessage[]): RoomMessage[] {
  const bySeq = new Map<number, RoomMessage>();
  for (const m of a) bySeq.set(m.seq, m);
  for (const m of b) bySeq.set(m.seq, m);
  return [...bySeq.values()].sort((x, y) => x.seq - y.seq);
}

/** room_message 이벤트의 메시지. 다른 이벤트거나 모양이 틀리면 null */
export function roomMessageOf(name: string, data: unknown): RoomMessage | null {
  if (name !== 'room_message' || !data || typeof data !== 'object') return null;
  const m = (data as { message?: RoomMessage }).message;
  return m && typeof m === 'object' && typeof m.roomId === 'number' && typeof m.seq === 'number' ? m : null;
}

/** 이 방에서 답을 쓰는 중인 봇(실행 id → 봇 id) */
export type Answering = Record<number, string>;

/** 지금 도는 실행 목록(/v1/runs)에서 이 방의 것만 */
export function answeringFromRuns(runs: Run[], roomId: number): Answering {
  return Object.fromEntries(runs.filter((r) => r.roomId === roomId).map((r) => [r.id, r.botId]));
}

/** run 이벤트로 답하는 봇을 넣고 뺀다. 이 방의 실행이 아니면 그대로 돌려준다. */
export function applyRunEvent(cur: Answering, roomId: number, name: string, data: unknown): Answering {
  const run = name === 'run' && data && typeof data === 'object' ? (data as { run?: Run }).run : undefined;
  if (!run || run.roomId !== roomId) return cur;
  if (run.status === 'done' || run.status === 'failed') {
    if (!(run.id in cur)) return cur;
    const next = { ...cur };
    delete next[run.id];
    return next;
  }
  return cur[run.id] === run.botId ? cur : { ...cur, [run.id]: run.botId };
}

/** 답하는 봇 이름(겹치지 않게, 먼저 시작한 순서) */
export function answeringNames(a: Answering, name: (id: string) => string): string[] {
  return [...new Set(Object.entries(a).sort(([x], [y]) => Number(x) - Number(y)).map(([, botId]) => name(botId)))];
}

/** 목록에 보일 한 줄: "나: …", "리서처: …", 안내는 글만 */
export function previewText(m: RoomMessage, name: (id: string) => string): string {
  const line = m.text.replace(/\s+/g, ' ').trim();
  if (m.role === 'user') return `나: ${line}`;
  if (m.role === 'bot') return `${name(m.botId ?? '')}: ${line}`;
  return line;
}

/** 멤버 이름 요약: 세 명까지 보이고 나머지는 "외 n명" */
export function memberSummary(names: string[], show = 3): string {
  const head = names.slice(0, show).join(', ');
  return names.length > show ? `${head} 외 ${names.length - show}명` : head;
}

/** 방 목록 순서: 최근 메시지가 있는 방부터, 메시지가 없으면 만든 순서 */
export function sortRooms<T extends { room: Room; last: RoomMessage | null }>(rows: T[]): T[] {
  const at = (r: T) => r.last?.createdAt ?? r.room.createdAt;
  return [...rows].sort((a, b) => at(b) - at(a) || b.room.id - a.room.id);
}
