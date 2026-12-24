import type { CardMark } from "@rakazo/contracts";
import { MessageBlock } from "@rakazo/contracts";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stableJsonValue } from "../../node/approval-effect-key.js";
import type { CardPhrase } from "./card-words.js";
import {
  actionName,
  CARD_PHRASES,
  cardRows,
  cleanWords,
  joinWords,
  row,
  say,
  wordCard,
} from "./card-words.js";

/** Stands for an app in another language, and shows what it was given. */
const other = (phrase: CardPhrase, values: string[]) => `<${[phrase, ...values].join("|")}>`;

describe("card words", () => {
  it("marks each sentence and its values where they stand in the English text", () => {
    const detail = joinWords(
      [say("spaceApart"), "Purple: 1", joinWords([say("name"), ": Kim"])],
      "\n",
    );
    expect(detail.text).toBe(`${CARD_PHRASES.spaceApart}\nPurple: 1\nName: Kim`);
    expect(wordCard(detail.text, detail.marks, other)).toBe("<spaceApart>\nPurple: 1\n<name>: Kim");
    expect(say("createSpace", "Trip")).toEqual({
      text: "Create space “Trip”?",
      marks: [{ at: [0, 20], say: "createSpace", values: [[14, 18]] }],
    });
  });

  it("leaves a sentence in English once it is cut or something in it is hidden", () => {
    const card = joinWords([joinWords([say("name"), ": Kim"]), say("createSpace", "k3y")], "\n");
    const cleaned = (clean: (text: string) => string) => {
      const { text, marks } = cleanWords(card, clean);
      return wordCard(text, marks, other);
    };
    expect(cleaned((text) => text)).toBe("<name>: Kim\n<createSpace|k3y>");
    expect(cleaned((text) => text.replace("k3y", "[redacted]"))).toBe(
      "<name>: Kim\nCreate space “[redacted]”?",
    );
    expect(cleaned((text) => `${text.slice(0, 24)}…`)).toBe("<name>: Kim\nCreate space “…");
    expect(cleaned((text) => `${text.slice(0, 2)}…`)).toBe("Na…");
    // Kept marks would also tell how long a hidden value was.
    const hidden = cleanWords(card, (text) => text.replace("k3y", "[redacted]"));
    expect(hidden.marks).toEqual([{ at: [0, 4], say: "name" }]);
  });

  it.each<[string, CardMark[]]>([
    ["an end before its start", [{ at: [6, 0], say: "name" }]],
    ["an end past the text", [{ at: [0, 90], say: "name" }]],
    [
      "places that overlap",
      [
        { at: [0, 4], say: "name" },
        { at: [0, 4], say: "name" },
      ],
    ],
    ["a name every object has", [{ at: [0, 4], say: "constructor" }]],
    ["a sentence this app does not know", [{ at: [0, 4], say: "later" }]],
    ["words that differ by one letter", [{ at: [6, 10], say: "name" }]],
    ["a sentence without its value", [{ at: [11, 21], say: "allow" }]],
  ])("shows every character once with %s", (_, marks) => {
    const text = "Name: name Allow Pay?";
    const once = wordCard(text, marks, (phrase) => CARD_PHRASES[phrase]);
    expect(once).toBe(text);
    // Only a place that says exactly its sentence is ever worded.
    const worded = wordCard(text, marks, other);
    expect([text, "<name>: name Allow Pay?"]).toContain(worded);
  });

  it("gives back the stored text in English, whatever the values and the marks", () => {
    const place = fc.tuple(fc.nat(60), fc.nat(60));
    const phrases = Object.keys(CARD_PHRASES) as CardPhrase[];
    const broken = fc.record({
      at: place,
      say: fc.constantFrom<string[]>("row", "action", ...phrases),
      values: fc.option(fc.array(place, { maxLength: 2 }), { nil: undefined }),
    });
    const english = (phrase: CardPhrase, values: string[]) =>
      CARD_PHRASES[phrase].replace("{0}", () => values[0]!);
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("”?", "\n", "$&", "{0}", "Name", "Allow ", "?", "가", "😀")),
        fc.array(broken),
        (parts, marks) => {
          const value = parts.join("");
          const lines = [say("createSpace", value), joinWords([say("name"), `: ${value}`])];
          const { text, marks: own } = joinWords([...lines, say("allow", value)], "\n");
          expect(wordCard(text, own, english)).toBe(text);
          expect(wordCard(text, marks, english)).toBe(text);
          expect(wordCard(text, own, other)).toBe(
            `<createSpace|${value}>\n<name>: ${value}\n<allow|${value}>`,
          );

          const chosen = say("useApp", "Kim");
          const card = joinWords(
            [say("spaceApart"), row(say("name"), value), row("X", "1"), row("Y", chosen)],
            "\n",
          );
          expect(cardRows(card.text, card.marks, other)).toEqual([
            { text: "<spaceApart>", sentence: true },
            { name: "<name>", text: value },
            { name: "X", text: "1" },
            { name: "Y", text: "<useApp|Kim>" },
          ]);
          // Whatever the marks, a card in rows leaves nothing out.
          const letters = (all: string[]) => all.join("").replace(/\s/g, "");
          const rows = cardRows(text, marks, english);
          expect(letters(rows.map(({ name, text }) => (name ? `${name}:${text}` : text)))).toBe(
            letters([text]),
          );
        },
      ),
    );
  });

  it("draws a row only where the text is that row, so an app from before rows sees text", () => {
    const { text, marks } = joinWords([row(say("name"), "Kim\nTo: Lee"), "To: Kim"], "\n");
    expect(text).toBe("Name: Kim\n  To: Lee\nTo: Kim");
    expect(wordCard(text, marks, other)).toBe("<name>: Kim\n  To: Lee\nTo: Kim");
    const rows = [{ name: "<name>", text: "Kim\nTo: Lee" }, { text: "To: Kim" }];
    expect(cardRows(text, marks, other)).toEqual(rows);
    expect(cardRows(text, [...marks, ...marks], other)).toEqual(rows);
    const tampered = text.replace("  To", "To");
    const whole = { text: "<name>: Kim\nTo: Lee\nTo: Kim", sentence: true };
    expect(cardRows(tampered, marks, other)).toEqual([whole]);
    expect(cardRows(text, undefined, other)).toEqual([{ text }]);
  });

  it("words a value that the server chose, and keeps the same words from a person", () => {
    const { text, marks } = joinWords(
      [row(say("name"), say("list")), row(say("name"), "List")],
      "\n",
    );
    expect(text).toBe("Name: List\nName: List");
    expect(wordCard(text, marks, other)).toBe("<name>: <list>\n<name>: List");
    expect(cardRows(text, marks, other)).toEqual([
      { name: "<name>", text: "<list>" },
      { name: "<name>", text: "List" },
    ]);
  });

  it("keeps each action on a line of its own, under the empty line that parts it", () => {
    const [read, send] = [
      actionName("Read"),
      joinWords([actionName("Send"), row("To", "1")], "\n"),
    ];
    const { text, marks } = joinWords(["Kim", joinWords([read, send], "\n\n")], "\n");
    expect(text).toBe("Kim\nRead\n\nSend\nTo: 1");
    expect(wordCard(text, marks, other)).toBe(text);
    expect(cardRows(text, marks, other)).toEqual([
      { text: "Kim" },
      { text: "Read", action: true },
      { text: "\nSend", action: true },
      { name: "To", text: "1" },
    ]);
  });

  it("reads a card with broken places as one without them", () => {
    const card = { kind: "ask", text: "Allow Pay?", status: "pending" };
    expect(MessageBlock.parse(card)).toStrictEqual(card);
    const places = [[{ at: [0], say: "allow" }], [{ at: ["0", 1], say: "allow" }], "allow"];
    for (const words of [...places.map((text) => ({ text })), null, "allow"]) {
      const read = MessageBlock.parse({ ...card, words });
      // The list of waiting approvals hashes each card, and fails on a value JSON cannot hold.
      expect(stableJsonValue(read)).toBe(stableJsonValue({ ...card, words: {} }));
    }
    const words = { text: [{ at: [0, 10], say: "later", values: [[6, 9]] }] };
    expect(MessageBlock.parse({ ...card, words })).toEqual({ ...card, words });
  });
});
