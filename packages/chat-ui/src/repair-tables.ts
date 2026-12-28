const MAY_HOLD_TABLE = /^[ \t>|:-]+$/m;
const DELIMITER_ROW = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const QUOTE = /^(?: {0,3}>)+/;
const LIST_MARKERS = /^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)+/;

type Line = {
  /** 인용 표시. 없으면 빈 글자. */
  quote: string;
  /** 인용 표시를 뺀 나머지. */
  rest: string;
  /** 인용 표시 뒤의 빈칸 수. */
  indent: number;
  /** 인용 표시 뒤에서 글이 시작하는 칸. 목록 표시도 센다. */
  column: number;
  listItem: boolean;
  text: string;
};

function readLine(source: string): Line {
  const quote = QUOTE.exec(source)?.[0] ?? "";
  const written = quote ? source.slice(quote.length).replace(/^ /, "") : source;
  const rest = written.replace(/^[ \t]+/, (blank) => blank.replaceAll("\t", "    "));
  const marker = LIST_MARKERS.exec(rest)?.[0] ?? "";
  const text = rest.slice(marker.length).trimStart();
  return {
    quote,
    rest,
    indent: rest.length - rest.trimStart().length,
    column: rest.length - text.length,
    listItem: marker !== "",
    text: text.trimEnd(),
  };
}

const quoteDepth = (line: Line) => line.quote.split(">").length - 1;

/** 표 한 줄의 칸. `\|`는 칸을 나누지 않는다. */
function rowCells(text: string): string[] {
  const cells = text.replace(/^\|/, "").split(/(?<!\\)\|/);
  if (cells.length > 1 && cells.at(-1)?.trim() === "") cells.pop();
  return cells;
}

/**
 * 봇이 표를 조금 어긋나게 써도 표로 그려지게 원문을 고친다. 코드 칸 안은 그대로 둔다.
 * - 글 바로 다음 줄에 시작한 표 앞과, 표 바로 다음 줄에 이어 쓴 글 앞에 빈 줄을 넣는다. 폰의 해석기는
 *   앞에 글이 붙은 표를 표로 보지 않고, 어느 해석기나 뒤에 붙은 글을 표의 한 줄로 본다.
 * - 구분 줄의 칸 수를 제목 줄에 맞춘다. 웹의 해석기는 다르면 표로 보지 않는다.
 * - `liftFromLists`면 목록 안의 표를 목록 밖으로 꺼낸다. 폰의 보기는 목록 안의 표를 그리지 않아
 *   내용이 통째로 사라진다.
 */
export function repairTables(markdown: string, { liftFromLists = false } = {}): string {
  if (!markdown.includes("|") || !MAY_HOLD_TABLE.test(markdown)) return markdown;
  const source = markdown.split(/\r\n|\r|\n/);
  const lines = source.map(readLine);
  const repaired: string[] = [];
  let changed = false;
  // 열린 코드 칸. `base`는 그 칸이 든 목록 항목의 글이 시작하는 칸이다.
  let fence: { run: string; depth: number; base: number } | undefined;
  let tableColumns = 0;
  // 지금 줄을 감싼 목록 항목마다 글이 시작하는 칸.
  let items: number[] = [];
  // 꺼낸 표와 같은 항목에 이어지는 줄에서 뺄 빈칸 수. 그대로 두면 그 줄이 코드가 된다.
  let lift = 0;

  const separate = (line: Line) => {
    if (!repaired.at(-1)?.replace(QUOTE, "").trim()) return;
    repaired.push(line.quote);
    changed = true;
  };
  const put = (line: Line, rest: string) => {
    repaired.push(line.quote ? `${line.quote} ${rest}` : rest);
    changed = true;
  };
  const keep = (line: Line, original: string) => {
    const cut = Math.min(lift, line.indent);
    if (cut > 0) put(line, line.rest.slice(cut));
    else repaired.push(original);
  };

  for (const [index, line] of lines.entries()) {
    const original = source[index] ?? "";
    // 인용이나 목록 항목이 끝나면 그 안의 코드 칸도 끝난다.
    if (
      fence &&
      (quoteDepth(line) < fence.depth || (line.text !== "" && line.indent < fence.base))
    ) {
      fence = undefined;
    }
    const run = FENCE.exec(line.text);
    if (fence) {
      if (
        run?.[1]?.startsWith(fence.run) &&
        !run[2]?.trim() &&
        !line.listItem &&
        quoteDepth(line) === fence.depth &&
        line.indent - fence.base < 4
      ) {
        fence = undefined;
      }
      keep(line, original);
      continue;
    }
    const outer = items.filter((column) => column <= line.indent).at(-1) ?? 0;
    // 네 칸 넘게 들여 쓴 줄은 코드이거나 앞 글에 이어진 줄이다.
    const indented = line.indent - outer >= 4;
    const opensFence = !indented && run?.[1] && !(run[1].startsWith("`") && run[2]?.includes("`"));

    if (tableColumns > 0) {
      if (line.text.includes("|") && !line.listItem && !opensFence) {
        keep(line, original);
        continue;
      }
      if (line.text) separate(line);
      tableColumns = 0;
    }

    if (line.text) {
      // 목록 밖으로 나온 글 바로 다음의 `2.`는 목록으로 읽히지 않는다.
      if (lift > 0 && line.listItem && !lines[index - 1]?.listItem) separate(line);
      lift = Math.min(lift, line.indent);
      if (line.listItem || !lines[index - 1]?.text) {
        items = items.filter((column) => column <= line.indent);
      }
      if (line.listItem && !indented) items.push(line.column);
    }

    if (indented) {
      keep(line, original);
      continue;
    }
    if (opensFence && run?.[1]) {
      const base = line.listItem ? line.column : outer;
      fence = { run: run[1], depth: quoteDepth(line), base };
      keep(line, original);
      continue;
    }

    const next = lines[index + 1];
    if (
      !next?.text.includes("|") ||
      !line.text.includes("|") ||
      next.quote !== line.quote ||
      next.listItem ||
      !DELIMITER_ROW.test(next.text) ||
      DELIMITER_ROW.test(line.text)
    ) {
      keep(line, original);
      continue;
    }

    const headers = rowCells(line.text);
    tableColumns = headers.length;
    const marks = rowCells(next.text);
    if (marks.length !== headers.length) {
      const text = `|${headers.map((_, column) => marks[column]?.trim() ?? "---").join("|")}|`;
      const rest = `${next.rest.slice(0, next.indent)}${text}`;
      lines[index + 1] = { ...next, rest, text };
      source[index + 1] = next.quote ? `${next.quote} ${rest}` : rest;
      changed = true;
    }

    const item = items.filter((column) => column <= line.column).at(-1);
    if (liftFromLists && item !== undefined) {
      separate(line);
      lift = line.column;
      put(line, line.text);
      continue;
    }
    const above = lines[index - 1];
    if (above?.text && !line.listItem) separate(line);
    keep(line, original);
  }
  return changed ? repaired.join("\n") : markdown;
}
