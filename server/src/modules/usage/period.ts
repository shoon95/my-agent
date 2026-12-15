import { localDayStart, localMonthStart } from '../../core/time.ts';

/** 주어진 시간대에서 오늘 0시와 이번 달 1일 0시(밀리초). 서버 OS 시간대(Docker는 보통 UTC)와 상관없다. */
export function periodStarts(now: number, timeZone: string): { day: number; month: number } {
  return { day: localDayStart(now, timeZone), month: localMonthStart(now, timeZone) };
}
