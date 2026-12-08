import type { Approval, ApprovalStatus } from './api';

/**
 * 앱이 들고 있는 승인 한 건.
 * - threadBotId: 이 승인을 기다리는 대화의 봇(실행을 시작한 봇). 일을 맡은 봇이 물어도 카드는 맡긴 봇의 대화에 뜬다.
 * - seenPending: 기다리는 상태로 받은 적이 있는지. 대화 화면은 이런 승인만 보여 준다(지난 기록만 읽은 것은 승인 화면에만).
 */
export type ApprovalEntry = Approval & { threadBotId: string | null; seenPending: boolean };

export type ApprovalMap = Record<number, ApprovalEntry>;

export function isApproval(x: unknown): x is Approval {
  if (!x || typeof x !== 'object') return false;
  const a = x as Partial<Approval>;
  return typeof a.id === 'number' && typeof a.tool === 'string' && typeof a.status === 'string' && typeof a.expiresAt === 'number';
}

/**
 * 승인 하나를 합친다. 상태는 pending에서 정해진 상태(승인·거절·만료)로만 가므로, 한 번 정해진 승인은 바꾸지 않는다.
 * fresh가 false면(그 사이 reset이 있었던 응답) pending은 믿을 수 없어 버리고 정해진 상태만 받는다.
 */
export function upsertApproval(map: ApprovalMap, a: Approval, owner: string | null, fresh = true): ApprovalMap {
  if (!isApproval(a)) return map;
  if (!fresh && a.status === 'pending') return map;
  const prev = map[a.id];
  const base = prev && prev.status !== 'pending' ? prev : a;
  const entry: ApprovalEntry = {
    ...base,
    threadBotId: prev?.threadBotId ?? owner,
    seenPending: !!prev?.seenPending || a.status === 'pending',
  };
  return { ...map, [a.id]: entry };
}

/** 끊긴 사이 기다리던 승인이 어떻게 됐는지 모르니 지운다. pending 목록(REST)이 다시 채운다. 정해진 승인은 남긴다. */
export function dropPending(map: ApprovalMap): ApprovalMap {
  return Object.fromEntries(Object.entries(map).filter(([, a]) => a.status !== 'pending'));
}

/** 화면에 보일 상태. 만료 시각이 지났으면 서버 알림이 오기 전이라도 만료로 보인다. */
export function shownStatus(a: Approval, now: number): ApprovalStatus {
  return a.status === 'pending' && now >= a.expiresAt ? 'expired' : a.status;
}

/** 기다리는 승인. 먼저 만료되는 것부터 */
export function pendingApprovals(map: ApprovalMap): ApprovalEntry[] {
  return Object.values(map)
    .filter((a) => a.status === 'pending')
    .sort((x, y) => x.expiresAt - y.expiresAt || x.id - y.id);
}

/** 정해진 승인. 최근에 정해진 것부터 limit개 */
export function settledApprovals(map: ApprovalMap, limit = 30): ApprovalEntry[] {
  return Object.values(map)
    .filter((a) => a.status !== 'pending')
    .sort((x, y) => (y.decidedAt ?? y.createdAt) - (x.decidedAt ?? x.createdAt) || y.id - x.id)
    .slice(0, limit);
}

/** 봇 대화에 보일 승인: 기다린 적이 있고 이 대화의 실행에서 나온 것 */
export function threadApprovals(map: ApprovalMap, botId: string): ApprovalEntry[] {
  return Object.values(map).filter((a) => a.seenPending && (a.threadBotId ?? a.botId) === botId);
}
