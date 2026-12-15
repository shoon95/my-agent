/** 멘션할 수 있는 멤버. 서버처럼 `@이름` 또는 `@id`로 부른다. */
export type Member = { id: string; name: string };

/**
 * 커서 바로 앞에서 쓰는 중인 멘션. `@` 뒤부터 커서까지 빈칸이 없어야 하고, `@` 앞은 글 처음이거나 빈칸이어야 한다
 * (메일 주소 a@b는 멘션이 아니다). 없으면 null.
 */
export function mentionQuery(text: string, cursor: number): { start: number; query: string } | null {
  for (let i = cursor - 1; i >= 0; i--) {
    const ch = text[i];
    if (/\s/.test(ch)) return null;
    if (ch === '@') return i === 0 || /\s/.test(text[i - 1]) ? { start: i, query: text.slice(i + 1, cursor) } : null;
  }
  return null;
}

/** 쓰는 중인 글자로 시작하는 멤버(이름 또는 id, 대소문자 무시). 글자가 없으면 모두 */
export function mentionCandidates<T extends Member>(members: T[], query: string): (T & { mention: string })[] {
  const q = query.toLowerCase();
  return members
    .filter((m) => m.name.toLowerCase().startsWith(q) || m.id.toLowerCase().startsWith(q))
    .map((m) => {
      // id로 검색해 후보가 하나뿐이어도 방 전체에서 같은 이름이 있는지 확인한다.
      const name = m.name.toLowerCase();
      const ambiguous = members.some((other) => other.id !== m.id && (other.name.toLowerCase() === name || other.id.toLowerCase() === name));
      return { ...m, mention: ambiguous ? m.id : m.name };
    });
}

/** start부터 커서까지를 `@이름 ` 또는 `@id `로 바꾼다. 뒤에 빈칸이 이미 있으면 하나만 둔다. */
export function insertMention(text: string, start: number, cursor: number, mention: string): { text: string; cursor: number } {
  const rest = text.slice(cursor);
  const token = `@${mention}`;
  const next = `${text.slice(0, start)}${token}${rest.startsWith(' ') ? '' : ' '}${rest}`;
  return { text: next, cursor: start + token.length + 1 };
}

/**
 * 글을 멘션과 나머지로 나눈다(말풍선에서 멘션만 강조). 서버와 같은 규칙: 뒤에 조사가 붙어도 되고(`@리서처가`), 메일 주소는 빼고,
 * 한 자리에서 여러 이름이 맞으면 가장 긴 것(`@작가2`는 작가가 아니라 작가2).
 */
export function mentionSpans(text: string, members: Member[]): { text: string; mention: boolean }[] {
  const out: { text: string; mention: boolean }[] = [];
  const lower = text.toLowerCase();
  let from = 0;
  for (let i = lower.indexOf('@'); i >= 0; i = lower.indexOf('@', i + 1)) {
    if (i > 0 && /[\p{L}\p{N}._%+-]/u.test(lower[i - 1])) continue;
    let len = 0;
    for (const m of members)
      for (const key of [m.name.toLowerCase(), m.id.toLowerCase()]) if (key && lower.startsWith(key, i + 1) && key.length > len) len = key.length;
    if (!len) continue;
    if (i > from) out.push({ text: text.slice(from, i), mention: false });
    out.push({ text: text.slice(i, i + 1 + len), mention: true });
    from = i + 1 + len;
    i = from - 1;
  }
  if (from < text.length) out.push({ text: text.slice(from), mention: false });
  return out;
}
