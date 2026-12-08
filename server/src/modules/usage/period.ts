/** 주어진 시간대에서 오늘 0시와 이번 달 1일 0시(밀리초). 서버 OS 시간대(Docker는 보통 UTC)와 상관없다. */
export function periodStarts(now: number, timeZone: string): { day: number; month: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  // 그 시간대의 지금 시각을 UTC처럼 읽은 값과 실제 시각의 차이가 시간대 오프셋이다.
  const asUtc = Date.UTC(
    +parts.year,
    +parts.month - 1,
    +parts.day,
    +parts.hour,
    +parts.minute,
    +parts.second,
  );
  const offset = asUtc - Math.floor(now / 1000) * 1000;
  return {
    day: Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset,
    month: Date.UTC(+parts.year, +parts.month - 1, 1) - offset,
  };
}
