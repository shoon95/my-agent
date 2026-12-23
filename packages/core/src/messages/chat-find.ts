/**
 * Tests a message's text for what someone typed to find it; null when they typed nothing. Any part
 * of a word matches, so "회의" finds "주간회의에서", and spacing around Hangul is ignored, so
 * "할일" and "할 일", or "PDF파일" and "PDF 파일", find each other.
 */
export function chatFindMatcher(query: string): ((text: string) => boolean) | null {
  const typed = query.normalize("NFC").trim();
  if (!typed) return null;
  const literal = typed.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  const exact = literal.replace(/(?<=[가-힣])\s+(?=[가-힣])/g, "\\s*").replace(/\s+/g, "\\s+");
  const respaced = literal
    .replace(/(?<=[가-힣])\s*(?=[가-힣a-z\d])|(?<=[a-z\d])\s*(?=[가-힣])/gi, "\\s*")
    .replace(/\s+/g, "\\s+");
  // With other spacing, a match never starts inside a number or a Latin word ("3시" is not in
  // "13 시"), and a short one with Hangul first only where a word starts ("가방" is not in
  // "내가 방에").
  const short = (typed.match(/[가-힣]/g) ?? []).length < 4;
  const from = `(?<![a-z\\d](?=[a-z\\d])${short ? "|[가-힣a-z\\d](?=[가-힣])" : ""})`;
  const pattern = new RegExp(`${exact}|${from}${respaced}`, "iu");
  return (text) => {
    const shown = text.normalize("NFC");
    // The second pass reads past Markdown marks: "**회의**는" shows as "회의는".
    return pattern.test(shown) || pattern.test(shown.replace(/[*_~`]+/g, ""));
  };
}
