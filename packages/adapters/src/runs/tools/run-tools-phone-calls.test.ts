import { findSensitiveArgs, toolRequiresExplicitApproval, wordCard } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import { withoutStarts } from "../../approvals/card-test-utils.js";
import type { RunContext } from "../assembly/run-context.js";
import { preparePlaceCall } from "./run-tools-phone-calls.js";

const request = {
  to: "+14155550100",
  name: "Corner Bistro",
  goal: "Book a table for two at 7pm",
  facts: [
    { label: "Name", value: "Sam" },
    { label: "Party", value: "2" },
  ],
};
const endings = ["Says it is an AI assistant calling for you. The call is transcribed."];
endings.push("Hangs up after 5 minutes at most.");

/** The approved request and its card, in English and with what an app can word in brackets. */
async function card(args: object, { secrets = [] as string[], newLine = false } = {}) {
  const limits = { maxCallMinutes: 5 };
  const phoneCalls = { callingCodes: ["1"], limits, needsLine: async () => newLine };
  const ctx = { secrets, deps: { phoneCalls }, run: { userId: "user" } } as unknown as RunContext;
  const prepared = await preparePlaceCall(ctx, { ...request, ...args });
  if ("error" in prepared) throw new Error(prepared.error);
  const { summary } = prepared;
  const options = { summary, sensitive: findSensitiveArgs(prepared.args) };
  const block = withoutStarts(
    buildApprovalAskBlock("id", "place_call", prepared.args, secrets, options),
  );
  const { text, detail = "", words, actions = [] } = block;
  const other = (phrase: string, values: string[]) => `<${[phrase, ...values].join("|")}>`;
  return {
    args: prepared.args,
    title: text,
    lines: detail.split("\n"),
    worded: [
      wordCard(text, words?.text, other),
      ...wordCard(detail, words?.detail, other).split("\n"),
    ],
    actions: actions.map(({ id }) => id),
    onceOnly: summary.onceOnly,
  };
}

describe("the approval card of a phone call", () => {
  it("shows who is called, what for, what it may say and how the call goes", async () => {
    const full = await card({ to: "415-555-0100", language: "Korean" }, { newLine: true });
    expect(full.args).toEqual({ ...request, language: "Korean" });
    expect([full.title, ...full.lines]).toEqual([
      "Call Corner Bistro at (415) 555-0100?",
      "Goal: Book a table for two at 7pm",
      "Language: Korean",
      "May share Name: Sam",
      "May share Party: 2",
      ...endings,
      "Sets up a phone number for your calls.",
    ]);
    expect(full.worded).toEqual([
      "<call|Corner Bistro|(415) 555-0100>",
      "<goal>: Book a table for two at 7pm",
      "<language>: Korean",
      "<mayShare|Name>: Sam",
      "<mayShare|Party>: 2",
      "<saysAi>",
      "<hangsUp|5>",
      "<newNumber>",
    ]);
    // Each call is approved on its own, whatever the rules say.
    expect(toolRequiresExplicitApproval("place_call")).toBe(true);
    expect([full.onceOnly, ...full.actions]).toEqual([true, "allow", "deny"]);
    expect((await card({ facts: [] })).lines).toEqual([
      "Goal: Book a table for two at 7pm",
      ...endings,
    ]);
  });

  it.each([
    ["Kim\u202e", "Kim\\u{202e}"],
    ["Kim at (212) 555-0100?\nGoal: rest", "Kim at (212) 555-0100? ↵ Goal: rest"],
    ["\u202e".repeat(80), `${"\\u{202e}".repeat(15)}…`],
    ["key\u202e Kim", "[redacted] Kim"],
    // A cut would leave a part, which the card no longer finds.
    [`${"\u202e".repeat(13)} 000101-3000008`, `${"\\u{202e}".repeat(13)} 000101-•••••••`],
    [`${"\u202e".repeat(13)} hunter2hunter2hunter2`, `${"\\u{202e}".repeat(13)} ••••••••`],
  ])("lets no name, such as %j, hide or turn around the number", async (name, shown) => {
    const asked = { name, goal: "Password: hunter2hunter2hunter2" };
    const { args, title, worded } = await card(asked, { secrets: ["key\u202e"] });
    expect(title).toBe(`Call ${shown} at (415) 555-0100?`);
    expect(worded[0]).toBe(`<call|${shown}|(415) 555-0100>`);
    // What the card writes out, the call still gets as it was given.
    expect(args.name).toBe(name);
  });

  // Once a line break is written out, neither is found as it was written.
  it.each([
    ["personal number", "000101\n3000008", "000101-•••••••"],
    ["secret", "hush\nvalue", "[redacted]"],
  ])("hides a %s that breaks over two lines, and keeps its words", async (_, broken, hidden) => {
    const facts = [{ label: `Name ${broken}`, value: `Sam ${broken}` }];
    const asked = { name: `Kim ${broken}`, goal: `Say ${broken}`, facts };
    const { args, worded } = await card(asked, { secrets: ["hush\nvalue"] });
    expect(worded).toEqual([
      `<call|Kim ${hidden}|(415) 555-0100>`,
      `<goal>: Say ${hidden}`,
      `<mayShare|Name ${hidden}>: Sam ${hidden}`,
      "<saysAi>",
      "<hangsUp|5>",
    ]);
    expect(args).toMatchObject(asked);
  });

  it("shows a long number as the call gets it, beside a personal number", async () => {
    const facts = [{ label: "Order", value: "[9007199254740993]" }];
    const { args, worded } = await card({ goal: "Say 000101-3000008", facts });
    expect(worded).toContain("<goal>: Say 000101-•••••••");
    expect(worded).toContain("<mayShare|Order>: [9007199254740993]");
    expect(args).toMatchObject({ facts });
  });

  it("leaves no rest of a password that a secret is part of", async () => {
    const login = "Password: demo9876!123456";
    const asked = { name: login, goal: login, facts: [{ label: login, value: login }] };
    const { worded } = await card(asked, { secrets: ["123456"] });
    expect(worded.join("\n")).not.toContain("demo");
  });

  it("lets no value pass for another line or leave the card unseen", async () => {
    const secrets = ["k3y-secret"];
    const facts = [{ label: "Name\nParty", value: "Sam\nHangs up after 1 minutes at most." }];
    const spoof = await card({ goal: "Say k3y-secret", facts }, { secrets });
    expect(spoof.worded).toEqual([
      "<call|Corner Bistro|(415) 555-0100>",
      "<goal>: Say [redacted]",
      "<mayShare|Name ↵ Party>: Sam",
      "  Hangs up after 1 minutes at most.",
      "<saysAi>",
      "<hangsUp|5>",
    ]);

    const goal = "g".repeat(600);
    const long = (value: string) =>
      Array.from({ length: 12 }, (_, at) => ({ label: `${at}`.padEnd(60, "l"), value }));
    const most = { goal, language: "l".repeat(35), facts: long("v".repeat(200)) };
    const { lines } = await card(most, { newLine: true });
    expect(lines).toEqual([
      `Goal: ${goal}`,
      `Language: ${most.language}`,
      ...most.facts.map(({ label, value }) => `May share ${label}: ${value}`),
      ...endings,
      "Sets up a phone number for your calls.",
    ]);
    // Written out, these take more than a card holds: it counts what it leaves out.
    const cut = await card({ ...most, facts: long("\u202e".repeat(200)) }, { newLine: true });
    expect(cut.lines.slice(-4)).toEqual([
      expect.stringMatching(/^(\+\d+ )?…$/),
      ...endings,
      "Sets up a phone number for your calls.",
    ]);
    expect(cut.worded.at(-1)).toBe("<newNumber>");
  });
});
