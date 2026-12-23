/**
 * Numbers a bot may call in South Korea, listed from the country's numbering rules (전기통신번호관리세칙,
 * Ministry of Science and ICT notice 2021-93). Whatever is not listed is refused: emergency and
 * other short numbers, 060 premium-rate, 050 personal, 030 and 080 numbers, carrier and
 * international prefixes, and satellite and pager numbers.
 */

/** "+82", with or without the 0 people keep after it, or the 0 a domestic number starts with. */
const TRUNK = String.raw`^(?:\+82-?(?:0-?)?|0)`;
/** Area codes. An exchange starts with 2 to 9: after an area code, 1 starts a short number such as 112. */
const AREA = new RegExp(
  String.raw`${TRUNK}(2|3[1-3]|4[1-4]|5[1-5]|6[1-4])-?([2-9]\d{2,3})-?(\d{4})$`,
);
/** Mobile and internet phones. */
const MOBILE_OR_INTERNET = new RegExp(String.raw`${TRUNK}(10|70)-?([2-9]\d{3})-?(\d{4})$`);
/**
 * A business's nationwide number, such as 1588. Each is named because collect call services, such
 * as 1541 and 1677, share the series.
 */
const NATIONWIDE =
  /^(?:\+82-?)?(15(?:22|33|44|51|66|77|88|99)|16(?:00|44|60|61|66|68|70|88)|18(?:00|11|33|55|77|99))-?(\d{4})$/;

/**
 * A callable number's parts as Koreans write them. `written` is its digit groups joined by
 * hyphens, after a "+" for one with a country code. A group may join parts but never split one,
 * so Tokyo's 03-1234-5678 is not read as 031-234-5678.
 */
function koreanParts(written: string): string[] | undefined {
  const [, prefix, ...rest] = AREA.exec(written) ?? MOBILE_OR_INTERNET.exec(written) ?? [];
  return prefix ? [`0${prefix}`, ...rest] : NATIONWIDE.exec(written)?.slice(1);
}

/** The number as E.164, or undefined when it is not one a bot may call. */
export function koreanNumber(written: string): string | undefined {
  const parts = koreanParts(written);
  return parts && `+82${parts.join("").replace(/^0/, "")}`;
}

/** "+82220000000" as "02-2000-0000". */
export function displayKoreanNumber(e164: string): string | undefined {
  return koreanParts(e164)?.join("-");
}

export function isKoreanNumber(e164: string): boolean {
  return e164.startsWith("+82");
}

/** Whether the number is one that may not connect from abroad. */
export function isKoreanNationwideNumber(e164: string): boolean {
  return NATIONWIDE.test(e164);
}
