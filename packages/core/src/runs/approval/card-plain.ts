import type { CardMark } from "@rakazo/contracts";
import type { CardPhrase, WordedText } from "./card-words.js";
import {
  CARD_PHRASES,
  EXPLAINS_MARK,
  explanation,
  joinWords,
  moveMark,
  ROW_MARK,
  row,
} from "./card-words.js";

/** A named value of a card: its name as written, and as the card's own word where it is one. */
export type NamedValue = { name: string; phrase?: CardPhrase; value: string };

/** Room for a value above the fold. The rest of a longer one opens with the details. */
const SHOWN_LENGTH = 160;
const SHOWN_LINES = 4;

/** The text between two places, with the marks inside it. */
function part({ text, marks }: WordedText, [from, to]: CardMark["at"]): WordedText {
  const inside = marks.filter(({ at }) => at[0] >= from && at[1] <= to);
  return { text: text.slice(from, to), marks: inside.map((mark) => moveMark(mark, -from)) };
}

function shortened(value: string): string {
  const lines = value.split("\n").slice(0, SHOWN_LINES).join("\n");
  const start = [...lines].slice(0, SHOWN_LENGTH).join("").trimEnd();
  return start === value ? value : `${start}…`;
}

/**
 * The name as the card's own word, such as `Schedule`, or the last of `Email · Subject`. What a value
 * was before, `Current · Schedule`, has none, so it waits in the details.
 */
function phraseOf(name: WordedText): CardPhrase | undefined {
  const last = name.marks.at(-1);
  if (name.marks[0]?.say === "current") return undefined;
  if (!last || last.at[1] !== name.text.length || !Object.hasOwn(CARD_PHRASES, last.say))
    return undefined;
  return last.say as CardPhrase;
}

/**
 * The card's detail with everything folded away but what a person needs to decide: what `inSight`
 * gives words for, the card's own sentences, and what explains the call already. Anything else, also of a
 * card made later, is out of sight until its details are opened, so no command, address or
 * instruction for a bot can show by being forgotten here.
 */
export function plainDetail(
  detail: WordedText,
  inSight: (value: NamedValue) => string | undefined,
): WordedText {
  const { text } = detail;
  const cut: WordedText[] = [];
  const marks: CardMark[] = [];
  /** The line around a sentence, where the card's own sentences are all that it holds. */
  const ownLine = ([start, stop]: CardMark["at"]): CardMark["at"] | undefined => {
    const from = text.lastIndexOf("\n", start - 1) + 1;
    const end = text.indexOf("\n", stop);
    const to = end < 0 ? text.length : end;
    let rest = "";
    let at = from;
    for (const mark of detail.marks) {
      if (mark.at[0] < at || mark.at[1] > to || !Object.hasOwn(CARD_PHRASES, mark.say)) continue;
      rest += text.slice(at, mark.at[0]);
      at = mark.at[1];
    }
    return /^[\s·,]*$/.test(rest + text.slice(at, to)) ? [from, to] : undefined;
  };
  let done = 0;
  for (const mark of detail.marks) {
    const { at, say, values: [nameAt, valueAt] = [] } = mark;
    const outer = at[0] >= done;
    if (outer && say === EXPLAINS_MARK) done = at[1];
    else if (outer && say === ROW_MARK && nameAt && valueAt) {
      done = at[1];
      const name = part(detail, nameAt);
      const value = text.slice(...valueAt).replaceAll("\n  ", "\n");
      const phrase = phraseOf(name);
      const shown = inSight({ name: name.text, ...(phrase ? { phrase } : {}), value });
      if (shown) {
        const short = shortened(shown);
        if (short === value) marks.push({ at, say: EXPLAINS_MARK });
        else cut.push(explanation(row(name, short)));
      }
    } else if (outer && Object.hasOwn(CARD_PHRASES, say)) {
      const line = ownLine(at);
      if (line) marks.push({ at: line, say: EXPLAINS_MARK });
      done = line ? line[1] : at[1];
    }
    marks.push(mark);
  }
  return joinWords([{ text, marks }, ...cut], "\n");
}

/** Whether a card tells anything before its details are opened. */
export const explainsItself = ({ marks }: WordedText) =>
  marks.some(({ say }) => say === EXPLAINS_MARK);
