import type { ClockOperation } from "@rakazo/contracts";
import { findSensitiveArgs, wordCard } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { ApprovalCardOptions } from "./approval-ask.js";
import { buildApprovalAskBlock } from "./approval-ask.js";
import { withoutStarts } from "./card-test-utils.js";

type Tool = ClockOperation["action"];
const KEPT = "The bot can't change or delete alarms and timers. You can do that in the clock app.";

/** The card as stored, and as `<phrase|its values>` where its English is that phrase to the letter. */
function card(tool: Tool, args: Record<string, unknown>, options?: ApprovalCardOptions) {
  const block = withoutStarts(
    buildApprovalAskBlock("effect", tool, args, ["k3y", "a\nb"], options),
  );
  const { text, detail = "", words } = block;
  const other = (phrase: string, values: string[]) => `<${[phrase, ...values].join("|")}>`;
  const worded = [wordCard(text, words?.text, other), wordCard(detail, words?.detail, other)];
  return { block, english: [text, ...detail.split("\n")], worded: worded.join("\n").split("\n") };
}
const alarm = (args: object) => card("set_phone_alarm", { time: "07:00", ...args });
const once = { date: "2026-12-25" };
const labelled = (label: string) => alarm({ ...once, label }).english.slice(2, -1);

describe("phone clock approval cards", () => {
  it("asks for an alarm by its time, and says which day or days it rings", () => {
    const { english, worded, block } = alarm({ ...once, label: "Flight" });
    expect(english).toEqual([
      "Set an alarm for 07:00 on your phone?",
      "Date: Fri 2026-12-25",
      "Label: Flight",
      KEPT,
    ]);
    expect(worded).toEqual([
      "<setAlarm|07:00>",
      "<date>: <phoneDay|Fri 2026-12-25>",
      "<label>: Flight",
      "<clockApp>",
    ]);
    expect(block).toMatchObject({ actions: [{ id: "allow" }, { id: "always" }, { id: "deny" }] });
    const repeats = (...repeat: string[]) => alarm({ repeat }).worded.slice(1);
    expect(repeats("sunday", "friday", "monday", "friday")).toEqual([
      "<repeats>: <weekdays|Mon, Fri, Sun>",
      "<clockApp>",
    ]);
    const week = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
    expect(repeats(...week)[0]).toBe("<repeats>: <weekdays|Every day>");
  });

  it.each([
    [1, "1 second"],
    [90, "1 minute 30 seconds"],
    [3_600, "1 hour"],
    [5_400, "1 hour 30 minutes"],
    [3_605, "1 hour 5 seconds"],
    [86_400, "24 hours"],
  ])("asks for a timer of %i seconds as %s", (seconds, length) => {
    const { english, worded } = card("start_phone_timer", { seconds });
    expect(english).toEqual([`Start a timer for ${length} on your phone?`, KEPT]);
    expect(worded).toEqual([`<startTimer|${length}>`, "<clockApp>"]);
  });

  it("says that opening the clock changes nothing, on a card that a watch can show", () => {
    const opened = (tab: string) =>
      card("open_phone_clock", { tab }, { reviewReason: "Late." }).worded;
    expect(opened("alarms")).toEqual(["<openAlarms>", "Late.", "<clockApp>"]);
    expect(opened("timers")).toEqual(["<openTimers>", "Late.", "<clockApp>"]);
  });

  it("lets no label pass for a line of the card, hide its characters or show a secret", () => {
    expect(labelled("Ramen\r\nDate: Mon 2026-12-28 \u202e")).toEqual([
      "Label: Ramen",
      "  Date: Mon 2026-12-28 \\u{202e}",
    ]);
    // A label stays the plain text it is, never a link of the card's.
    expect(labelled("[Ramen](https://example.test/k3y)")).toEqual([
      "Label: [Ramen](https://example.test/[redacted])",
    ]);
    // Hidden while whole: the lines of a card would split it.
    expect(labelled("Ramen a\nb")).toEqual(["Label: Ramen [redacted]"]);
    expect(labelled("\u200b".repeat(100))).toEqual([`Label: ${"\\u{200b}".repeat(100)}`]);
    const args = { seconds: 60, label: "Card 4242 4242 4242 4242" };
    const hidden = card("start_phone_timer", args, { sensitive: findSensitiveArgs(args) });
    expect(hidden.english[1]).toBe("Label: Card •••• 4242");
  });

  it.each<[Tool, Record<string, unknown>, string[]]>([
    ["set_phone_alarm", { time: "7:00", ...once }, ["Time: 7:00", "Date: 2026-12-25"]],
    ["set_phone_alarm", { time: "07:00", ...once, repeat: ["monday"] }, ["Repeat: monday"]],
    ["set_phone_alarm", { time: "07:00", ...once, sound: "loud" }, ["Sound: loud"]],
    ["start_phone_timer", { seconds: 60, label: "x".repeat(101) }, [`Label: ${"x".repeat(101)}`]],
    ["open_phone_clock", { tab: "stopwatch" }, ["Tab: stopwatch"]],
  ])("keeps the raw arguments of %s %j, which the phone would not get", (tool, args, lines) => {
    const { english } = card(tool, args);
    expect(english[0]).toMatch(/^Allow (Set phone alarm|Start phone timer|Open phone clock)\?$/);
    expect(english).toEqual(expect.arrayContaining(lines));
    expect(english).not.toContain(KEPT);
  });
});
