/** 화면에 보이는 숫자·시간·긴 글 처리. 기기 시간대를 따른다. */

/** 1234567 → "1,234,567" */
export function formatCount(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "오후 3:05" */
export function clock(d: Date): string {
  const h = d.getHours();
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 오늘이면 "오후 3:05", 어제면 "어제 오후 3:05", 올해면 "12월 3일 오후 3:05", 그 전이면 "2025년 12월 3일" */
export function formatWhen(ms: number, now: number): string {
  const d = new Date(ms);
  const today = new Date(now);
  const startOf = (back: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime();
  if (ms >= startOf(0)) return clock(d);
  if (ms >= startOf(1)) return `어제 ${clock(d)}`;
  if (d.getFullYear() === today.getFullYear()) return `${d.getMonth() + 1}월 ${d.getDate()}일 ${clock(d)}`;
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}

/** 접어서 보여 줄 만큼 긴 글인지(세 줄 넘게 쓰거나 140자 넘음) */
export function isLong(s: string): boolean {
  return s.length > 140 || s.split('\n').length > 3;
}
