import type { CardMark } from "@rakazo/contracts";

/**
 * The sentences and labels the server writes on approval cards, which apps show in their own
 * language (`packages/i18n/src/chat/approval-card.ts`). `{0}` stands for a value.
 */
export const CARD_PHRASES = {
  allow: "Allow {0}?",
  createSpace: "Create space “{0}”?",
  spaceApart:
    "Bots, groups, chats, files, memory, and integrations in this space stay separate from other spaces.",
  command: "Command",
  name: "Name",
  addEvent: "Add calendar event “{0}”?",
  addReminder: "Add reminder “{0}”?",
  completeReminder: "Complete reminder?",
  // Dates and times are ISO text and the last value an IANA zone. Apps write them out.
  day: "{0} · All day ({1})",
  days: "{0} – {1} · All day ({2})",
  moment: "{0} ({1})",
  span: "{0} – {1} ({2})",
  everyDays: "Repeats every {0} day(s)",
  everyWeeks: "Repeats every {0} week(s)",
  repeatCount: "{0} occurrences",
  location: "Location",
  calendar: "Calendar",
  list: "List",
  notes: "Notes",
  sendEmail: "Allow Send email → {0}?",
  to: "To",
  text: "Text",
  cc: "Cc",
  bcc: "Bcc",
  subject: "Subject",
  body: "Body",
  fetch: "Fetch {0}?",
  updateRoutine: "Update “{0}”?",
} as const;
export type CardPhrase = keyof typeof CARD_PHRASES;

/** A card's English text, and where the sentences above and their values stand in it. */
export type WordedText = { text: string; marks: CardMark[] };
type Span = CardMark["at"];

/** The sentence in English, marked. */
export function say(phrase: CardPhrase, ...values: string[]): WordedText {
  let text = "";
  const spans: Span[] = [];
  // Split at `{0}`, every second piece is the number of a value.
  CARD_PHRASES[phrase].split(/\{(\d)\}/).forEach((piece, index) => {
    const start = text.length;
    // No card text holds a NUL, so a mark without its value matches nothing.
    text += index % 2 ? (values[Number(piece)] ?? "\0") : piece;
    if (index % 2) spans[Number(piece)] = [start, text.length];
  });
  const mark = { at: [0, text.length] as Span, say: phrase };
  return { text, marks: [spans.length ? { ...mark, values: spans } : mark] };
}

export function joinWords(parts: (string | WordedText)[], separator = ""): WordedText {
  let text = "";
  const marks: CardMark[] = [];
  parts.forEach((part, index) => {
    if (index) text += separator;
    const start = text.length;
    if (typeof part === "string") {
      text += part;
      return;
    }
    const move = ([from, to]: Span): Span => [from + start, to + start];
    for (const { at, say, values } of part.marks)
      marks.push({ at: move(at), say, ...(values ? { values: values.map(move) } : {}) });
    text += part.text;
  });
  return { text, marks };
}

/** Redacts or cuts the text. Marks from the first change on no longer fit, so they are dropped. */
export function cleanWords(
  { text, marks }: WordedText,
  clean: (text: string) => string,
): WordedText {
  const cleaned = clean(text);
  let same = 0;
  while (same < cleaned.length && cleaned[same] === text[same]) same++;
  return { text: cleaned, marks: marks.filter(({ at }) => at[1] <= same) };
}

/**
 * The text with each marked sentence as `word` puts it, and everything else as stored. A mark
 * counts only where the text is that English sentence to the letter, so a card never shows
 * anything that its stored text does not say.
 */
export function wordCard(
  text: string,
  marks: CardMark[] | undefined,
  word: (phrase: CardPhrase, values: string[]) => string,
): string {
  let shown = "";
  let from = 0;
  for (const { at, say: phrase, values = [] } of marks ?? []) {
    const [start, end] = at;
    if (start < from || end < start || !isCardPhrase(phrase)) continue;
    const stored = text.slice(start, end);
    const parts = values.map(([first, last]) => text.slice(first, last));
    if (say(phrase, ...parts).text !== stored) continue;
    shown += text.slice(from, start) + (word(phrase, parts) || stored);
    from = end;
  }
  return shown + text.slice(from);
}

/** A newer server can name a sentence that this app does not know. */
function isCardPhrase(name: string): name is CardPhrase {
  return Object.hasOwn(CARD_PHRASES, name);
}
