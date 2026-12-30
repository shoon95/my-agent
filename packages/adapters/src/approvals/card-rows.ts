import type { WordedText } from "@rakazo/core";
import { actionName, cleanWords, joinWords, previewLine, row, sliceWellFormed } from "@rakazo/core";

type Words = string | WordedText;

/**
 * A value on a card under its name. `rank` is its place by shape alone, since any value may name
 * who or where a call reaches: short lines first, then long lists, long lines, and last what has
 * line breaks, which an address seldom has and a message often does. `phrase` is the text as one
 * of the card's own words.
 */
export type ValueRow = { name: Words; text: string; phrase?: WordedText; rank: 0 | 1 | 2 | 3 };
/**
 * The rows of one action. A batch names the action above them, and how often it runs. `again`
 * says that the card has named it before, so that apps count each action once.
 */
export type CardGroup = { heading?: string; times?: string; again?: boolean; rows: ValueRow[] };

const SHORT_LENGTH = 200;

/** Text as its lines, with a sign for each character that hides or turns others around. */
export const plainLines = (text: string) =>
  text
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map((line) => line.split("\t").map(previewLine).join("\t"))
    .join("\n");

/** `value` comes redacted: a cut could leave a part of a secret that no search finds. */
export function valueRow(name: Words, value: string, list = false): ValueRow {
  const text = plainLines(value);
  const long = list ? 1 : 2;
  return { name, text, rank: text.includes("\n") ? 3 : text.length > SHORT_LENGTH ? long : 0 };
}

export const byRank = <T extends Pick<ValueRow, "rank">>(rows: T[]) =>
  rows.toSorted((a, b) => a.rank - b.rank);

/** Cuts a long name, and numbers those that a cut makes alike. `cuts` holds the card's own. */
function cutName(name: string, limit: number, cuts: Map<string, Map<string, number>>): string {
  if (name.length <= limit) return name;
  const start = `${sliceWellFormed(name, limit)}…`;
  const alike = cuts.get(start) ?? new Map<string, number>();
  const number = alike.get(name) ?? alike.size + 1;
  cuts.set(start, alike.set(name, number));
  return number > 1 ? `${start} (${number})` : start;
}

/** What a cut card holds past its limit: short lines, and the names of values it cuts. */
const SPARE_LENGTH = 400;
/** Fits what a cut value ends in, as in `… (+12345)`. */
const CUT_SIGN_LENGTH = 12;

/** Counts what it leaves out in characters as people do, not in the halves of an emoji. */
export function cutText(text: string, length: number): string {
  const start = sliceWellFormed(text, length);
  return start === text ? text : `${start}… (+${[...text.slice(start.length)].length})`;
}

/** The lines that fit, each whole. */
export function fittingLines(lines: string[], limit: number): string[] {
  let end = 0;
  for (let length = -1; end < lines.length; end++) {
    length += lines[end]!.length + 1;
    if (length > limit) break;
  }
  return lines.slice(0, end);
}

/** A card indents the lines after the first. */
const drawnLength = (text: string) => text.length + 2 * (text.split("\n").length - 1);

/** How much of the text a card has room for. */
function fittingLength(text: string, room: number): number {
  let at = 0;
  for (let used = 0; at < text.length; at++) {
    used += drawnLength(text[at]!);
    if (used > room) break;
  }
  return at;
}

function drawGroups(lead: WordedText, groups: CardGroup[], end: string[] = []): WordedText {
  const drawn = groups.map(({ heading, again, rows }) => {
    const above = heading ? [again ? heading : actionName(heading)] : [];
    return joinWords([...above, ...rows.map((it) => row(it.name, it.phrase ?? it.text))], "\n");
  });
  const parts = [lead, joinWords(drawn, "\n\n")].filter(({ text }) => text);
  return joinWords([...parts, ...end], "\n");
}

/**
 * The card's text. Over the limit, room goes to one action after another, and in each to its short
 * lines in their order, then to the others by rank, the shortest first. A cut value says how many
 * characters it leaves out, and the last line how many values the card has no room for, with those
 * `left` out before. Every cut card ends in an ellipsis.
 */
export function cardText(top: Words[], groups: CardGroup[], limit: number, left = 0): WordedText {
  const cuts = new Map<string, Map<string, number>>();
  const named = groups.map(({ heading, times = "", again, rows }) => ({
    again,
    heading: heading && cutName(heading, 100, cuts) + times,
    rows: rows.map((it) => ({
      ...it,
      name: typeof it.name === "string" ? cutName(it.name, 60, cuts) : it.name,
    })),
  }));
  const whole = drawGroups(joinWords(top, "\n"), named, cuts.size ? ["…"] : []);
  if (!left && whole.text.length <= limit) return whole;

  const lead = cleanWords(joinWords(top, "\n"), (text) => cutText(text, limit));
  // The first action has no empty line above it.
  let room = limit + SPARE_LENGTH - lead.text.length + 2;
  const shown = named.flatMap(({ heading, again, rows }) => {
    let above = heading ? heading.length + 2 : 0;
    if (!rows.length) {
      // An action without values, which its name alone stands for.
      const fits = room >= above;
      if (fits) room -= above;
      else left++;
      return fits ? [{ heading, again, rows }] : [];
    }
    const kept = new Map<ValueRow, string>();
    const inTurn = rows.toSorted(
      (a, b) => a.rank - b.rank || (a.rank && a.text.length - b.text.length),
    );
    for (const it of inTurn) {
      const before = above + joinWords([it.name]).text.length + "\n: ".length;
      const free = room - before - (it.rank && SPARE_LENGTH);
      let { text } = it;
      if (drawnLength(text) > free) {
        if (!it.rank || room < before + CUT_SIGN_LENGTH) {
          left++;
          continue;
        }
        // A cut would take as much room as a tiny value.
        if (drawnLength(text) > CUT_SIGN_LENGTH) text = cutText(text, fittingLength(text, free));
      }
      kept.set(it, text);
      room -= before + drawnLength(text);
      above = 0;
    }
    const drawn = rows.flatMap((it) => (kept.has(it) ? { ...it, text: kept.get(it)! } : []));
    if (heading && !again && !drawn.length) left++;
    return drawn.length ? [{ heading, again, rows: drawn }] : [];
  });
  return drawGroups(lead, shown, [left ? `+${left} …` : "…"]);
}
