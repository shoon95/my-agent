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

/** 같은 이름, 첫 단어가 다른 멤버의 id인 이름, 질문과 합치면 더 긴 이름이 되는 경우만 id로 부른다. */
function mentionKey(m: Member, members: Member[]): string {
  const name = m.name.toLowerCase();
  const first = name.split(/\s/, 1)[0];
  const ambiguous = members.some((other) => {
    const id = other.id.toLowerCase();
    if (name.startsWith(`[${id}]`)) return true;
    if (other.id === m.id) return false;
    const label = other.name.toLowerCase();
    return id === first || label === name || label.startsWith(`${name} `);
  });
  return ambiguous ? m.id : m.name;
}

/** 쓰는 중인 글자로 시작하는 멤버(이름 또는 id, 대소문자 무시). 글자가 없으면 모두 */
export function mentionCandidates<T extends Member>(members: T[], query: string): (T & { mention: string })[] {
  const q = query.toLowerCase();
  return members
    .filter((m) => m.name.toLowerCase().startsWith(q) || m.id.toLowerCase().startsWith(q))
    .map((m) => ({ ...m, mention: mentionKey(m, members) }));
}

/** 선택한 id 뒤의 질문까지 합쳐 다른 고유 이름으로 읽힐 때만 id의 끝을 표시한다. */
function mentionToken(key: string, members: Member[]): string {
  const prefix = `${key.toLowerCase()} `;
  const overlap = members.some((m) => {
    const name = m.name.toLowerCase();
    return name.startsWith(prefix) && !duplicateName(members, name);
  });
  return overlap ? `[${key}]` : key;
}

/** 해당 멤버의 이름이나 id 뒤에 빈칸을 둔다. 뒤에 빈칸이 이미 있으면 하나만 둔다. */
export function insertMention(text: string, start: number, cursor: number, mention: string, members: Member[] = []): { text: string; cursor: number } {
  const rest = text.slice(cursor);
  const token = `@${mentionToken(mention, members)}`;
  const next = `${text.slice(0, start)}${token}${rest.startsWith(' ') ? '' : ' '}${rest}`;
  return { text: next, cursor: start + token.length + 1 };
}

function duplicateName(members: Member[], name: string): boolean {
  return members.filter((m) => m.name.toLowerCase() === name).length > 1;
}

function mentionAt(lower: string, start: number, members: Member[]): { id: string; len: number } | undefined {
  let best: { id: string; len: number } | undefined;
  let wordId = false;
  for (const m of members) {
    const id = m.id.toLowerCase();
    if (lower.startsWith(`[${id}]`, start)) return { id: m.id, len: id.length + 2 };
    if (!id || !lower.startsWith(id, start)) continue;
    if (/\s/.test(lower[start + id.length] ?? ' ')) wordId = true;
    if (id.length > (best?.len ?? 0)) best = { id: m.id, len: id.length };
  }
  for (const m of members) {
    const name = m.name.toLowerCase();
    if (name.length <= (best?.len ?? 0) || !lower.startsWith(name, start)) continue;
    // 고유한 이름은 끝까지 읽되, 같은 이름이 여럿이면 앞의 명시적인 id를 따른다.
    if (wordId && duplicateName(members, name)) continue;
    best = { id: m.id, len: name.length };
  }
  return best;
}

/**
 * 글을 멘션과 나머지로 나눈다(말풍선에서 멘션만 강조). 서버와 같은 규칙: 뒤에 조사가 붙어도 되고(`@리서처가`), 메일 주소는 빼고,
 * 대괄호로 구분된 id와 동명이인을 제외하면 가장 긴 것(`@작가2`는 작가가 아니라 작가2).
 */
export function mentionSpans(text: string, members: Member[]): { text: string; mention: boolean }[] {
  const out: { text: string; mention: boolean }[] = [];
  const lower = text.toLowerCase();
  let from = 0;
  for (let i = lower.indexOf('@'); i >= 0; i = lower.indexOf('@', i + 1)) {
    if (i > 0 && /[\p{L}\p{N}._%+-]/u.test(lower[i - 1])) continue;
    const len = mentionAt(lower, i + 1, members)?.len;
    if (!len) continue;
    if (i > from) out.push({ text: text.slice(from, i), mention: false });
    out.push({ text: text.slice(i, i + 1 + len), mention: true });
    from = i + 1 + len;
    i = from - 1;
  }
  if (from < text.length) out.push({ text: text.slice(from), mention: false });
  return out;
}
