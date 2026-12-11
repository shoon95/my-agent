import type { Handoff, HandoffStatus } from './api';

/** seen: 기다리거나 조작 중인 상태로 받은 적이 있는지. 대화와 승인 화면은 이런 넘겨받기만 보여 준다(지난 기록이 끼어들지 않게). */
export type HandoffEntry = Handoff & { seen: boolean };
export type HandoffMap = Record<number, HandoffEntry>;

/** 상태가 나아가는 순서. 늦게 온 앞 단계 상태로 되돌아가지 않고, 끝난 것은 바꾸지 않는다. */
const STEP: Record<HandoffStatus, number> = { pending: 0, active: 1, returned: 2, denied: 2, idle: 2, expired: 2, closed: 2 };

export const isOpen = (s: HandoffStatus) => s === 'pending' || s === 'active';

export function isHandoff(x: unknown): x is Handoff {
  if (!x || typeof x !== 'object') return false;
  const h = x as Partial<Handoff>;
  return (
    typeof h.id === 'number' &&
    typeof h.botId === 'string' &&
    typeof h.status === 'string' &&
    h.status in STEP &&
    typeof h.expiresAt === 'number' &&
    typeof h.createdAt === 'number' &&
    typeof h.site === 'string'
  );
}

/** 하나를 합친다. fresh가 false면(그 사이 reset이 있었던 응답) 열린 상태는 믿을 수 없어 끝난 상태만 받는다. */
export function upsertHandoff(map: HandoffMap, h: unknown, fresh = true): HandoffMap {
  if (!isHandoff(h)) return map;
  if (!fresh && isOpen(h.status)) return map;
  const prev = map[h.id];
  // 서버가 다시 시작하면 번호를 1부터 다시 쓴다. 같은 번호라도 더 나중에 만든 요청이면 새 요청으로 바꾸고, 이전 요청의 늦은 응답은 버린다.
  if (prev && h.createdAt > prev.createdAt) return { ...map, [h.id]: { ...h, seen: isOpen(h.status) } };
  if (prev && h.createdAt < prev.createdAt) return map;
  if (prev && (STEP[prev.status] === 2 || STEP[h.status] < STEP[prev.status])) return map;
  return { ...map, [h.id]: { ...h, seen: !!prev?.seen || isOpen(h.status) } };
}

/** 끊긴 사이 무엇이 됐는지 모르니 열린 것을 지운다. 목록(REST)이 다시 채운다. */
export function dropOpen(map: HandoffMap): HandoffMap {
  return Object.fromEntries(Object.entries(map).filter(([, h]) => !isOpen(h.status)));
}

/** 화면에 보일 상태. 잡기를 기다리다 시간이 지났으면 서버 알림 전이라도 만료로 보인다. */
export function shownHandoffStatus(h: Handoff, now: number): HandoffStatus {
  return h.status === 'pending' && now >= h.expiresAt ? 'expired' : h.status;
}

/** 봇 대화에 보일 넘겨받기(요청 순) */
export function threadHandoffs(map: HandoffMap, botId: string): Handoff[] {
  return Object.values(map)
    .filter((h) => h.seen && h.botId === botId)
    .sort((x, y) => x.id - y.id);
}

/** 승인 화면: 열린 것 먼저(조작 중 → 기다림, 만료 순), 이어서 이번에 본 끝난 것을 최근 것부터 limit개 */
export function screenHandoffs(map: HandoffMap, limit = 3): Handoff[] {
  const all = Object.values(map).filter((h) => h.seen);
  const open = all.filter((h) => isOpen(h.status)).sort((x, y) => STEP[y.status] - STEP[x.status] || x.expiresAt - y.expiresAt);
  const ended = all
    .filter((h) => !isOpen(h.status))
    .sort((x, y) => (y.endedAt ?? 0) - (x.endedAt ?? 0) || y.id - x.id)
    .slice(0, limit);
  return [...open, ...ended];
}

export const pendingHandoffs = (map: HandoffMap) => Object.values(map).filter((h) => h.status === 'pending');

/** 끝난 이유를 사람이 읽는 말로 */
export const ENDED_TEXT: Record<Exclude<HandoffStatus, 'pending' | 'active'>, string> = {
  returned: '봇에게 돌려줬어요. 봇이 이어서 해요.',
  denied: '거절했어요. 봇이 다른 방법을 찾아요.',
  idle: '1분 동안 입력이 없어 봇에게 돌아갔어요.',
  expired: '시간이 지나 끝났어요.',
  closed: '봇 브라우저가 닫혀 끝났어요.',
};
