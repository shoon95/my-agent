import { formatCount } from '../../shared/format.ts';
import type { UsageTotals } from './api';

/** 달러 금액. 1센트보다 작으면 소수 넷째 자리까지(서버가 넷째 자리에서 반올림한다). */
export function formatUsd(v: number): string {
  if (v > 0 && v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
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
