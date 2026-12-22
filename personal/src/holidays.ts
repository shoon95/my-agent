/**
 * 한국 공휴일 계산. 비서가 앞일을 내다볼 때(명절 표 예매, 연휴 준비 등) 판단 자료로 쓴다.
 * 설날·추석·부처님오신날은 Node에 들어 있는 한국 음력(ICU dangi 달력)으로 날짜를 구한다(해마다 표를 고치지 않게).
 * 대체공휴일 규칙(2023년부터)
 * - 설날·추석 연휴: 연휴가 일요일이나 다른 공휴일과 겹치면 연휴 다음 첫 평일 하루
 * - 삼일절·어린이날·부처님오신날·광복절·개천절·한글날·성탄절: 토·일요일이나 다른 공휴일과 겹치면 다음 첫 평일 하루
 * - 신정·현충일: 대체공휴일 없음
 * 선거일·임시공휴일처럼 미리 알 수 없는 날은 빠진다.
 */
export type Holiday = { date: string; name: string };

const DAY_MS = 24 * 60 * 60_000;
const SOLAR: ReadonlyArray<readonly [string, string, boolean]> = [
  // [월-일, 이름, 대체공휴일 대상]
  ["01-01", "신정", false],
  ["03-01", "삼일절", true],
  ["05-05", "어린이날", true],
  ["06-06", "현충일", false],
  ["08-15", "광복절", true],
  ["10-03", "개천절", true],
  ["10-09", "한글날", true],
  ["12-25", "성탄절", true],
];

const lunarFormat = new Intl.DateTimeFormat("en-US-u-ca-dangi", {
  timeZone: "UTC",
  month: "numeric",
  day: "numeric",
});
const cache = new Map<number, Holiday[]>();

/** 그해(양력) 공휴일 목록. 날짜 순서이고, 같은 날 둘이면 둘 다 넣는다. */
export function koreanHolidays(year: number): Holiday[] {
  const hit = cache.get(year);
  if (hit) return hit;
  // 날짜(UTC 0시 밀리초) → 그날의 공휴일들
  const days = new Map<
    number,
    Array<{ name: string; sub: "none" | "single" | "block" }>
  >();
  const add = (t: number, name: string, sub: "none" | "single" | "block") =>
    days.set(t, [...(days.get(t) ?? []), { name, sub }]);
  for (const [md, name, sub] of SOLAR)
    add(Date.parse(`${year}-${md}T00:00:00Z`), name, sub ? "single" : "none");
  // 설날 연휴는 전년 음력 12월 말에 걸칠 수 있어 전해 12월부터 훑는다. 윤달(예: "6bis")은 숫자가 달라 맞지 않는다.
  const blocks: Array<{ name: string; start: number }> = [];
  for (
    let t = Date.UTC(year - 1, 11, 1);
    t < Date.UTC(year + 1, 0, 2);
    t += DAY_MS
  ) {
    const p = Object.fromEntries(
      lunarFormat.formatToParts(t).map((x) => [x.type, x.value]),
    );
    if (p.month === "1" && p.day === "1")
      blocks.push({ name: "설날", start: t - DAY_MS });
    else if (p.month === "8" && p.day === "15")
      blocks.push({ name: "추석", start: t - DAY_MS });
    else if (p.month === "4" && p.day === "8") add(t, "부처님오신날", "single");
  }
  for (const b of blocks)
    for (let i = 0; i < 3; i++)
      add(b.start + i * DAY_MS, i === 1 ? b.name : `${b.name} 연휴`, "block");

  // 날짜 순서로 대체공휴일을 붙인다. 앞에서 붙인 대체공휴일도 "이미 쉬는 날"로 본다.
  const taken = (t: number) =>
    days.has(t) || [0, 6].includes(new Date(t).getUTCDay());
  for (const t of [...days.keys()].sort((a, b) => a - b)) {
    const list = days.get(t) ?? [];
    const subs = list.filter((h) => h.sub !== "none");
    if (!subs.length) continue;
    const dow = new Date(t).getUTCDay();
    const weekend = subs.some((h) =>
      h.sub === "block" ? dow === 0 : dow === 0 || dow === 6,
    );
    if (!weekend && list.length < 2) continue;
    // 연휴는 연휴가 끝난 다음부터, 나머지는 그날 다음부터 첫 평일을 찾는다.
    let from = t;
    while (
      subs.some((h) => h.sub === "block") &&
      days.get(from + DAY_MS)?.some((h) => h.sub === "block")
    )
      from += DAY_MS;
    let d = from + DAY_MS;
    while (taken(d)) d += DAY_MS;
    const base = subs[0].name.replace(/ 연휴$/, "");
    add(d, `대체공휴일(${base})`, "none");
  }

  const out = [...days.entries()]
    .filter(([t]) => new Date(t).getUTCFullYear() === year)
    .sort(([a], [b]) => a - b)
    .flatMap(([t, list]) =>
      list.map((h) => ({
        date: new Date(t).toISOString().slice(0, 10),
        name: h.name,
      })),
    );
  cache.set(year, out);
  return out;
}

/** from 날짜부터 days일 안(그날 포함)의 공휴일. from은 "YYYY-MM-DD"(회원 시간대의 오늘). */
export function holidaysAhead(from: string, days: number): Holiday[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = start + days * DAY_MS;
  const y = new Date(start).getUTCFullYear();
  return [y, y + 1].flatMap(koreanHolidays).filter((h) => {
    const t = Date.parse(`${h.date}T00:00:00Z`);
    return t >= start && t < end;
  });
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** 판단 자료 한 줄: "- 2026-09-25(금) 추석" */
export function holidayLine(h: Holiday): string {
  return `- ${h.date}(${WEEKDAYS[new Date(`${h.date}T00:00:00Z`).getUTCDay()]}) ${h.name}`;
}
