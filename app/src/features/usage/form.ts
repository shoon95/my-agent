import { formatCount } from '../../shared/format.ts';
import type { MemberLimit } from './api';

/** 관리자가 정할 수 있는 하루 한도의 최댓값(server/src/modules/usage/limit.ts의 MAX_DAILY_USD) */
export const MAX_DAILY_USD = 10_000;

/** 한도 바꾸기 칸. amount를 비우면 기본값으로 되돌린다. noLimit이면 이 구성원은 한도가 없다. */
export type LimitDraft = { amount: string; noLimit: boolean };

/** 서버에 보낼 일: 값 정하기(PUT, null이면 한도 없음) 또는 기본값으로 되돌리기(DELETE) */
export type LimitChange = { kind: 'set'; dailyUsd: number | null } | { kind: 'reset' };

/** 지금 값으로 칸을 채운다. 기본값을 쓰는 구성원은 칸이 비어 있다. */
export const limitDraft = (m: Pick<MemberLimit, 'custom' | 'dailyUsd'>): LimitDraft => ({
  amount: m.custom && m.dailyUsd !== null ? String(m.dailyUsd) : '',
  noLimit: m.custom && m.dailyUsd === null,
});

/** 칸 값을 서버에 보낼 일로. 금액은 0~10000달러, 소수 둘째 자리까지. 앞의 $와 공백은 받아 준다. */
export function validateLimit(d: LimitDraft): { ok: true; change: LimitChange } | { ok: false; error: string } {
  if (d.noLimit) return { ok: true, change: { kind: 'set', dailyUsd: null } };
  // 칸이 정말 비었을 때만 기본값으로 되돌린다($만 남으면 형식 오류).
  if (!d.amount.trim()) return { ok: true, change: { kind: 'reset' } };
  const raw = d.amount.trim().replace(/^\$\s*/, '');
  const n = /^\d+(\.\d{1,2})?$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 0 && n <= MAX_DAILY_USD))
    return { ok: false, error: `0부터 ${formatCount(MAX_DAILY_USD)}까지 달러로 적어 주세요(소수 둘째 자리까지). 비우면 기본값이에요.` };
  return { ok: true, change: { kind: 'set', dailyUsd: n } };
}
