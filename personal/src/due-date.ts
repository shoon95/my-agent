const day = 86_400_000;
const names = "월화수목금토일";
const near: Record<string, number> = {
  오늘: 0,
  금일: 0,
  내일모레: 2,
  모레: 2,
  내일: 1,
  명일: 1,
  익일: 1,
};
/** 그날이 기한임을 뜻하는 말. 사이에 시각이 있어도 된다. */
const limit = String.raw`(?:\s*(?:오전|오후|저녁|밤|\d{1,2}시(?:\s*(?:반|\d{1,2}분))?))*\s*(?:전\s?)?(?:까지|중으로|중에|안으로|안에|내로)`;
const weekday = String.raw`(?:\s*\(?[${names}](?:요일\)?|\)))?`;
/** 그날부터 하는 일이라 기한이 아니다. */
const since = String.raw`(?!${weekday}[\s)]*(?:이후|부터|(?:후|뒤)(?:에|(?![가-힣]))))`;
const dates = (after: string) =>
  new RegExp(
    String.raw`(?<!(?:지난|저번|매)\s*주?\s*|\d)(?:` +
      [
        `(?<near>${Object.keys(near).join("|")})(?!모레)`,
        String.raw`(?:(?<week>이번\s*주|금주|다음\s*주|차주)\s*)?(?<name>[${names}])요일`,
        String.raw`(?:(?<year>\d{4}년|\d\d년|내년|작년)\s*)?(?<month>\d{1,2})월\s*(?<date>\d{1,2})일${weekday}`,
        String.raw`(?:(?:(?<year>내년|작년)\s*|(?<year>\d{4})\/)?(?<month>\d{1,2})\/(?<date>\d{1,2})|(?<date>\d{1,2})일(?!\s*(?:간|동안|이내|안|내|만|후|뒤|차)))${after}${weekday}`,
      ].join("|") +
      `)${since}(?<limit>${limit})?`,
    "g",
  );
// "3일 정도"나 "1/2"와 헷갈리지 않게 뒤에 오는 말을 본다. 기한만 적는 칸에서는 날짜만 적기도 한다.
const spoken = dates(String.raw`(?=\s*(?:에|\(|오전|오후|전?\s?까지))`);
const listed = dates(String.raw`(?!\d|\s*(?:정도|쯤))`);
/** 글에 적힌 해. 적지 않았으면 없다. */
const named = (year: string | undefined, now: number) =>
  year &&
  ({ 내년: now + 1, 작년: now - 1 }[year] ??
    parseInt(year) + (parseInt(year) < 100 ? 2000 : 0));

/**
 * 글에 적힌 기한. 글을 쓴 날(from)에서 센다. 하루로 정할 수 없으면 빈 글이다.
 * relative가 false이면 쓴 날을 몰라도 되는 "12월 18일"만 읽는다. field는 기한만 적는 칸이다.
 * 몇 년인지 모르는 "내년"이 있어도 읽지 않는다.
 */
export function dueDate(
  text: string,
  from: string,
  { relative = true, field = false } = {},
) {
  const start = Date.parse(from);
  const now = new Date(start);
  if (!relative && /[내작]년|올해/.test(text)) return "";
  const written = text.matchAll(field ? listed : spoken);
  const found = [...written].flatMap(({ groups = {} }) => {
    // 어느 날인지 모르는 날도 날이다. "12/24 또는 25일"을 24일로 읽지 않는다.
    if (!relative && !groups.month) return [{ at: NaN, firm: !!groups.limit }];
    // 문장에서는 "오늘 말씀하신 자료"처럼 지난 일을 말할 때가 많다.
    if (near[groups.near] === 0 && !groups.limit && !field) return [];
    let at: number;
    if (groups.date) {
      const wanted = Number(groups.date);
      const index = groups.month ? Number(groups.month) - 1 : now.getUTCMonth();
      const year = named(groups.year, now.getUTCFullYear());
      const pick = (months: number) => {
        const day = new Date(
          Date.UTC(year || now.getUTCFullYear(), index + months, wanted),
        );
        return day.getUTCDate() === wanted ? day.getTime() : NaN;
      };
      at = pick(0);
      if (!groups.month && at < start) at = pick(1);
      // 1월을 말하는 12월이면 내년이다. 얼마 지나지 않은 날은 지난 일을 말한 것이다.
      if (!year && at < start - 180 * day) at = pick(12);
    } else if (groups.name) {
      // 월요일이 0이다.
      const ahead = names.indexOf(groups.name) - ((now.getUTCDay() + 6) % 7);
      const next = /다음|차주/.test(groups.week ?? "") ? 7 : 0;
      at = start + (groups.week ? ahead + next : (ahead + 7) % 7 || 7) * day;
    } else at = start + near[groups.near] * day;
    // "금요일 전까지"는 그 전날까지고, "금요일 3시 전까지"는 그날까지다.
    if (/^\s*전/.test(groups.limit ?? "")) at -= day;
    return at >= start ? [{ at, firm: !!groups.limit }] : [];
  });
  const firm = found.filter((x) => x.firm);
  const days = new Set((firm.length ? firm : found).map((x) => x.at));
  const [only] = days;
  if (days.size > 1 || !only) return "";
  return new Date(only).toISOString().slice(0, 10);
}
