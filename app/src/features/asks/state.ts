import type { Ask, AskOption, AskStatus } from './api';

/** seen: 기다리는 상태로 받은 적이 있는지. 대화는 이런 카드만 보여 준다(지난 기록이 끼어들지 않게). */
export type AskEntry = Ask & { seen: boolean };
export type AskMap = Record<number, AskEntry>;

/** 상태가 나아가는 순서. 끝난 것(답함·만료)은 바꾸지 않는다. */
const STEP: Record<AskStatus, number> = { pending: 0, answered: 1, expired: 1 };

export function isAsk(x: unknown): x is Ask {
  if (!x || typeof x !== 'object') return false;
  const a = x as Partial<Ask>;
  return (
    typeof a.id === 'number' &&
    typeof a.botId === 'string' &&
    typeof a.question === 'string' &&
    Array.isArray(a.options) &&
    typeof a.status === 'string' &&
    a.status in STEP &&
    typeof a.createdAt === 'number' &&
    typeof a.expiresAt === 'number'
  );
}

/** 하나를 합친다. fresh가 false면(그 사이 reset이 있었던 응답) 기다림 상태는 믿을 수 없어 끝난 상태만 받는다. */
export function upsertAsk(map: AskMap, a: unknown, fresh = true): AskMap {
  if (!isAsk(a)) return map;
  if (!fresh && a.status === 'pending') return map;
  const prev = map[a.id];
  // 서버를 새로 만들면 번호를 1부터 다시 쓴다. 더 나중에 만든 카드면 새 카드로 바꾸고, 이전 카드의 늦은 응답은 버린다.
  if (prev && a.createdAt > prev.createdAt) return { ...map, [a.id]: { ...a, seen: a.status === 'pending' } };
  if (prev && a.createdAt < prev.createdAt) return map;
  if (prev && (STEP[prev.status] === 1 || STEP[a.status] < STEP[prev.status])) return map;
  return { ...map, [a.id]: { ...a, seen: !!prev?.seen || a.status === 'pending' } };
}

/** 끊긴 사이 무엇이 됐는지 모르니 기다리는 카드를 지운다. 목록(REST)이 다시 채운다. */
export function dropPendingAsks(map: AskMap): AskMap {
  return Object.fromEntries(Object.entries(map).filter(([, a]) => a.status !== 'pending'));
}

/** 화면에 보일 상태. 답을 기다리다 시간이 지났으면 서버가 알리기 전이라도 만료로 보인다. */
export function shownAskStatus(a: Ask, now: number): AskStatus {
  return a.status === 'pending' && now >= a.expiresAt ? 'expired' : a.status;
}

/** 봇 대화에 보일 카드(보낸 순) */
export function threadAsks(map: AskMap, botId: string): Ask[] {
  return Object.values(map)
    .filter((a) => a.seen && a.botId === botId)
    .sort((x, y) => x.id - y.id);
}

/** 버튼 바로 아래에 보일 안내. 고르면 무엇을 기억하는지 보이게 한다. */
export function rememberText(o: AskOption): string | null {
  return o.remember ? `고르면 기억해요: ${o.remember}` : null;
}

/** 고른 답(답하기 전이거나 번호가 맞지 않으면 null) */
export function chosenLabel(a: Ask): string | null {
  return a.answer === null ? null : (a.options[a.answer]?.label ?? null);
}

/** 답하기 오류 코드 → 보일 말 */
export function askError(code: string | null): string {
  switch (code) {
    case 'not_found':
      return '없는 질문이에요.';
    case 'expired':
      return '시간이 지나 답할 수 없어요.';
    case 'already_answered':
      return '이미 답한 질문이에요.';
    case 'bad_choice':
      return '고를 수 없는 답이에요. 화면을 다시 불러 주세요.';
    case 'daily_limit':
      return '오늘 쓸 수 있는 양을 다 써서 지금은 답을 보낼 수 없어요.';
    case 'offline':
      return '서버에 연결하지 못했어요.';
    default:
      return '답을 보내지 못했어요. 다시 눌러 주세요.';
  }
}
