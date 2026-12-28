const MAY_HOLD_TABLE = /^[ \t>|:-]+$/m;
const DELIMITER_ROW = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const QUOTE = /^(?: {0,3}>)+/;
// 표시 뒤에 다섯 칸 넘게 띄우면 한 칸만 표시에 들고 나머지는 코드의 들여쓰기다.
const LIST_MARKERS = /^(?: *(?:[-*+]|\d{1,9}[.)]) {1,4}(?! ))*(?: *(?:[-*+]|\d{1,9}[.)]) (?= ))?/;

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
  /** 목록 표시와 같은 줄에서 들여 쓴 코드가 시작한다. */
  codeItem: boolean;
  text: string;
};

/** `column`칸에서 시작하는 글의 탭을 다음 네 칸 자리까지의 빈칸으로 바꾼다. */
function expandTabs(text: string, column: number): string {
  let expanded = "";
  for (const char of text) {
    expanded += char === "\t" ? " ".repeat(4 - ((column + expanded.length) % 4)) : char;
  }
  return expanded;
}

/** 인용 표시와 그 뒤의 한 칸이 차지하는 칸 수. */
const quoteWidth = (quote: string) => (quote ? quote.length + 1 : 0);

/** `depth`를 주면 인용 표시를 그만큼만 벗긴다. 코드 칸 안의 `>`는 내용이다. */
function readLine(source: string, depth = Number.POSITIVE_INFINITY): Line {
  let quote = "";
  for (let level = 0; level < depth; level++) {
    const mark = /^ {0,3}>/.exec(source.slice(quote.length))?.[0];
    if (!mark) break;
    quote += mark;
  }
  const rest = quote ? source.slice(quote.length).replace(/^ /, "") : source;
  const spaced = rest.replace(/^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*/, (start) =>
    expandTabs(start, quoteWidth(quote)),
  );
  const marker = LIST_MARKERS.exec(spaced)?.[0] ?? "";
  const text = spaced.slice(marker.length).trimStart();
  return {
    quote,
    rest,
    indent: spaced.length - spaced.trimStart().length,
    column: marker ? marker.length : spaced.length - text.length,
    listItem: marker !== "",
    codeItem: marker !== "" && spaced.length - text.length > marker.length,
    text: text.trimEnd(),
  };
}

/** 앞의 빈칸을 `columns`칸 뺀다. 나머지 글과 탭은 그대로 둔다. */
function outdent({ quote, rest }: Line, columns: number): string {
  const start = quoteWidth(quote);
  let index = 0;
  let removed = 0;
  while (removed < columns && (rest[index] === " " || rest[index] === "\t")) {
    removed += rest[index] === "\t" ? 4 - ((start + removed) % 4) : 1;
    index++;
  }
  return " ".repeat(Math.max(0, removed - columns)) + rest.slice(index);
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
  const lines = source.map((line) => readLine(line));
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
    // 앞으로 당기면 탭의 너비가 달라진다. 코드로 읽히는 데 필요한 네 칸은 빈칸으로 쓰고, 코드 내용인
    // 나머지는 그대로 둔다.
    const code = fence ? 0 : Math.min(4, line.indent - cut);
    if (cut > 0) put(line, " ".repeat(code) + outdent(line, cut + code));
    else repaired.push(original);
  };

  for (const [index, read] of lines.entries()) {
    let line = read;
    const original = source[index] ?? "";
    if (fence) {
      const inside = readLine(original, fence.depth);
      // 인용이나 목록 항목이 끝나면 그 안의 코드 칸도 끝난다.
      if (quoteDepth(inside) < fence.depth || (inside.text !== "" && inside.indent < fence.base)) {
        fence = undefined;
      } else {
        line = inside;
      }
    }
    const run = FENCE.exec(line.text);
    if (fence) {
      const closes = run?.[1]?.startsWith(fence.run) && !run[2]?.trim();
      if (closes && !line.listItem && line.indent - fence.base < 4) fence = undefined;
      keep(line, original);
      continue;
    }
    const outer = items.filter((column) => column <= line.indent).at(-1) ?? 0;
    // 네 칸 넘게 들여 쓴 줄은 코드이거나 앞 글에 이어진 줄이다.
    const continued = line.indent - outer >= 4;
    const indented = continued || line.codeItem;
    const opensFence = !indented && run?.[1] && !(run[1].startsWith("`") && run[2]?.includes("`"));

    if (tableColumns > 0) {
      if (line.text.includes("|") && !line.listItem && !opensFence) {
        keep(line, original);
        continue;
      }
      // 들여 쓴 글 앞에 빈 줄을 넣으면 그 글이 코드가 된다.
      if (line.text && !continued) separate(line);
      tableColumns = 0;
    }

    if (line.text) {
      // 목록 밖으로 나온 글 바로 다음의 `2.`는 목록으로 읽히지 않는다.
      if (lift > 0 && line.listItem && !lines[index - 1]?.listItem) separate(line);
      lift = Math.min(lift, line.indent);
      if (line.listItem || !lines[index - 1]?.text) {
        items = items.filter((column) => column <= line.indent);
      }
      if (line.listItem && !continued) items.push(line.column);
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
      next.indent - (line.listItem ? line.column : outer) >= 4 ||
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
      const rest = `${" ".repeat(next.indent)}${text}`;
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
