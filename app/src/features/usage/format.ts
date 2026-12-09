import { clock, formatCount } from '../../shared/format.ts';
import type { LimitStatus, UsageTotals } from './api';

/** 달러 금액. 1센트보다 작으면 소수 넷째 자리까지(서버가 넷째 자리에서 반올림한다). */
export function formatUsd(v: number): string {
  if (v > 0 && v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

/** 남은 금액. 실제보다 많아 보이지 않게 센트 아래를 버린다($0.9976 → $0.99). 1센트보다 적게 남으면 넷째 자리까지. */
export function formatRemaining(v: number): string {
  if (v > 0 && v < 0.01) return formatUsd(v);
  return `$${(Math.floor(v * 100 + 1e-9) / 100).toFixed(2)}`;
}

/** 사용량 화면의 한 기간: 요금이 먼저, 그다음 호출 수와 토큰 */
export function usageRows(u: UsageTotals): { label: string; value: string }[] {
  return [
    { label: 'API 요금 환산', value: formatUsd(u.costUsd) },
    { label: '모델 호출', value: `${formatCount(u.requests)}번` },
    { label: '입력 토큰', value: formatCount(u.inputTokens) },
    { label: '출력 토큰', value: formatCount(u.outputTokens) },
    { label: '캐시에서 읽은 토큰', value: formatCount(u.cacheReadTokens) },
  ];
}

/** 한도가 다시 열리는 시각(기기 시간대): "오늘 오후 3:00", "내일 오전 12:00", 그 뒤면 "12월 10일 오전 9:00" */
export function formatResetsAt(ms: number, now: number): string {
  const d = new Date(ms);
  const t = new Date(now);
  const day = (back: number) => new Date(t.getFullYear(), t.getMonth(), t.getDate() + back).getTime();
  if (ms >= day(0) && ms < day(1)) return `오늘 ${clock(d)}`;
  if (ms >= day(1) && ms < day(2)) return `내일 ${clock(d)}`;
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${clock(d)}`;
}

/** 하루 한도 값: "$2.00" 또는 "한도 없음" */
export const describeLimit = (dailyUsd: number | null) => (dailyUsd === null ? '한도 없음' : formatUsd(dailyUsd));

/** 한도가 어디서 왔는지 */
export const limitSource = (l: Pick<LimitStatus, 'custom'>) => (l.custom ? '관리자가 정한 한도' : '기본 한도');

/** 하루 한도가 0이라 날이 바뀌어도 쓸 수 없다(한도를 올려야 쓴다). */
export const zeroLimit = (l: Pick<LimitStatus, 'dailyUsd'>) => l.dailyUsd !== null && l.dailyUsd <= 0;

/** 한도를 다 썼을 때 보이는 안내. 다 쓰지 않았으면 null. 한도가 0이면 기다려도 열리지 않으니 한도를 올려야 한다고 알린다. */
export function limitNotice(l: LimitStatus, now: number): string | null {
  if (!l.exceeded) return null;
  if (zeroLimit(l))
    return l.custom
      ? '하루 한도가 $0이라 쓸 수 없어요. 관리자가 한도를 올려야 쓸 수 있어요.'
      : '하루 기본 한도가 $0이라 쓸 수 없어요. 관리자가 이 구성원의 한도를 정하거나 서버 운영자가 기본 한도를 올려야 쓸 수 있어요.';
  return `오늘 한도를 다 썼어요. ${formatResetsAt(l.resetsAt, now)}에 다시 열려요.`;
}

/**
 * 오늘이 끝나는 시각(resetsAt, 다음 자정)이 지났다(화면을 연 채 날이 바뀌었다). 사용량을 다시 읽어
 * 오늘 쓴 금액·남은 금액·다음 시각을 고친다. 한도가 없어도 오늘 쓴 금액을 보이므로 다시 읽는다.
 */
export const resetPassed = (l: Pick<LimitStatus, 'resetsAt'>, now: number) => now >= l.resetsAt;

/** 쓴 비율(0~1). 한도가 없으면 null, 한도가 0이면 다 쓴 것으로 본다. */
export function usedRatio(l: LimitStatus): number | null {
  if (l.dailyUsd === null) return null;
  if (l.dailyUsd <= 0) return 1;
  return Math.min(1, Math.max(0, l.usedUsd / l.dailyUsd));
}

/** 사용량 화면 "오늘 한도"의 큰 글자와 줄들. 한도가 없거나 0이면 다시 열리는 시각을 보이지 않는다. */
export function limitView(l: LimitStatus, now: number) {
  const rows: { label: string; value: string; note?: string }[] = [
    { label: '오늘 쓴 금액', value: formatUsd(l.usedUsd) },
    { label: '하루 한도', value: describeLimit(l.dailyUsd), note: l.dailyUsd === null && !l.custom ? undefined : limitSource(l) },
  ];
  if (l.dailyUsd !== null && !zeroLimit(l)) rows.push({ label: '다시 열리는 시각', value: formatResetsAt(l.resetsAt, now) });
  return {
    headline: l.remainingUsd === null ? '한도 없음' : `${formatRemaining(l.remainingUsd)} 남음`,
    ratio: usedRatio(l),
    notice: limitNotice(l, now),
    rows,
  };
}

/** 구성원 한 줄 요약: "오늘 $0.12 · 남음 $1.88" (한도가 없으면 남음 없이) */
export function memberSummary(l: LimitStatus): string {
  const used = `오늘 ${formatUsd(l.usedUsd)}`;
  return l.remainingUsd === null ? used : `${used} · 남음 ${formatRemaining(l.remainingUsd)}`;
}

/** 구성원 한도 메뉴를 보일지: /v1/me의 admin이 정확히 true일 때만(못 읽었거나 예전 서버면 숨긴다) */
export const canManageLimits = (me: { admin?: unknown } | null | undefined) => me?.admin === true;
