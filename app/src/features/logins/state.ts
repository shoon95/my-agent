import type { LoginRequest, LoginRequestStatus, SavedLogin } from './api';

/**
 * 앱이 들고 있는 로그인 요청 한 건(값은 없다).
 * seen: 기다리거나 넣는 중인 상태로 받은 적이 있는지. 대화와 승인 화면은 이런 요청만 보여 준다.
 */
/** seen: 기다리거나 넣는 중일 때 본 요청(카드로 보인다). stale: 끊겼다 다시 이어져 지금 상태를 모른다(숨기고, 다음 응답이 채운다). */
export type LoginEntry = LoginRequest & { seen: boolean; stale?: boolean };

export type LoginMap = Record<number, LoginEntry>;

type ListOpts = { status?: LoginRequestStatus; limit?: number };

/**
 * 재연결 때 다시 읽을 로그인 요청. 세 조회(기다림·넣는 중·최근)를 모두 기다려, 성공한 것만 이 순서로 잇는다.
 * 응답이 온 순서와 상관없이 처음 보는 요청도 진행 중 상태를 먼저 거쳐(seen) 카드로 보이고, 하나가 실패해도 나머지는 남는다.
 */
export async function reloadLogins(list: (opts: ListOpts) => Promise<{ requests: LoginRequest[] }>): Promise<LoginRequest[]> {
  const res = await Promise.allSettled([list({ status: 'pending' }), list({ status: 'answered' }), list({ limit: 50 })]);
  return res.flatMap((r) => (r.status === 'fulfilled' ? r.value.requests : []));
}

/** 상태가 나아가는 순서. 뒤 단계 상태는 늦게 온 앞 단계 상태로 되돌아가지 않는다. */
const STEP: Record<LoginRequestStatus, number> = { pending: 0, answered: 1, succeeded: 2, failed: 2, denied: 2, expired: 2 };

export const isActive = (s: LoginRequestStatus) => s === 'pending' || s === 'answered';

export function isLoginRequest(x: unknown): x is LoginRequest {
  if (!x || typeof x !== 'object') return false;
  const r = x as Partial<LoginRequest>;
  return (
    typeof r.id === 'number' &&
    typeof r.botId === 'string' &&
    (r.kind === 'login' || r.kind === 'code') &&
    typeof r.origin === 'string' &&
    typeof r.status === 'string' &&
    r.status in STEP &&
    Array.isArray(r.fields) &&
    typeof r.expiresAt === 'number'
  );
}

/**
 * 요청 하나를 합친다. 끝난 요청은 바꾸지 않는다.
 * fresh가 false면(그 사이 reset이 있었던 응답) 기다림·넣는 중은 믿을 수 없어 버리고 끝난 상태만 받는다.
 */
export function upsertLogin(map: LoginMap, r: unknown, fresh = true): LoginMap {
  if (!isLoginRequest(r)) return map;
  if (!fresh && isActive(r.status)) return map;
  const prev = map[r.id];
  // 상태를 모르는(stale) 요청은 순서 검사 없이 새 상태로 채운다. 본 기록(seen)은 이어받는다.
  if (prev && !prev.stale && STEP[r.status] < STEP[prev.status]) return map;
  if (prev && !prev.stale && STEP[prev.status] === 2) return map;
  return { ...map, [r.id]: { ...r, seen: !!prev?.seen || isActive(r.status) } };
}

/**
 * 연속 실패로 멈췄다(login_blocked). 같은 봇·사이트 요청에 멈춤을 표시한다.
 * 실패 횟수는 그 요청 때의 값을 그대로 둔다(1/3로 실패한 카드가 3/3으로 바뀌지 않게).
 */
export function markBlocked(map: LoginMap, login: unknown): LoginMap {
  if (!login || typeof login !== 'object') return map;
  const l = login as Partial<SavedLogin>;
  if (typeof l.botId !== 'string' || typeof l.origin !== 'string') return map;
  let next = map;
  for (const r of Object.values(map)) {
    if (r.botId !== l.botId || r.origin !== l.origin || r.blocked) continue;
    next = { ...next, [r.id]: { ...r, blocked: true } };
  }
  return next;
}

/**
 * 끊긴 사이 무엇이 됐는지 모르니 끝나지 않은 요청을 숨긴다(stale). 목록(REST)이나 이벤트가 지금 상태로 채운다.
 * 지우지 않고 본 기록을 남겨서, 그 사이 끝난 요청(예: 넣는 중 → 실패)도 원래 카드로 결과를 보인다.
 */
export function dropActive(map: LoginMap): LoginMap {
  let next = map;
  for (const r of Object.values(map)) if (isActive(r.status) && !r.stale) next = { ...next, [r.id]: { ...r, stale: true } };
  return next;
}

/** 화면에 보일 상태. 만료 시각이 지났으면 서버 알림이 오기 전이라도 만료로 보인다. */
export function shownLoginStatus(r: LoginRequest, now: number): LoginRequestStatus {
  return r.status === 'pending' && now >= r.expiresAt ? 'expired' : r.status;
}

/** 기다리는 요청. 먼저 만료되는 것부터 */
export function pendingLogins(map: LoginMap): LoginEntry[] {
  return Object.values(map)
    .filter((r) => r.status === 'pending' && !r.stale)
    .sort((x, y) => x.expiresAt - y.expiresAt || x.id - y.id);
}

/** 봇 대화에 보일 요청: 기다리거나 넣는 중으로 본 적이 있는 이 봇의 요청 */
export function threadLogins(map: LoginMap, botId: string): LoginEntry[] {
  return Object.values(map).filter((r) => r.seen && !r.stale && r.botId === botId);
}

/** 승인 화면에 보일 요청: 끝나지 않은 것 먼저(만료 순), 이어서 이번에 본 끝난 요청을 최근 것부터 limit개 */
export function screenLogins(map: LoginMap, limit = 5): LoginEntry[] {
  const all = Object.values(map).filter((r) => r.seen && !r.stale);
  const active = all.filter((r) => isActive(r.status)).sort((x, y) => x.expiresAt - y.expiresAt || x.id - y.id);
  const done = all
    .filter((r) => !isActive(r.status))
    .sort((x, y) => (y.decidedAt ?? y.createdAt) - (x.decidedAt ?? x.createdAt) || y.id - x.id)
    .slice(0, limit);
  return [...active, ...done];
}
