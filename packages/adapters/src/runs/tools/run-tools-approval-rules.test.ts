import { cardRows, plainCardTitle, wordCard } from "@rakazo/core";
import { currentDbContext } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { buildApprovalAskBlock } from "../../approvals/approval-ask.js";
import type { RunContext } from "../assembly/run-context.js";
import { prepareApprovalRuleSuggestion } from "./run-tools-approval-rules.js";

const app = { connectorId: "composio", resourceId: "gmail", toolName: "GMAIL_SEND_EMAIL" };
const server = (catalogGroup: string, toolName = "create_event") => ({
  ...{ connectorId: "mcp", resourceId: "server-1", catalogGroup, toolName },
});
const long = `run_${"very_".repeat(30)}long`;
const connector = new Map(
  Object.entries({
    GMAIL_SEND_EMAIL: { ...app, connectionId: "work" },
    "mcp__integration-136e3e21__create_event": server("Google Calendar (개인)"),
    mcp__trick__create_event: server("Notes”? \\*b* \u202ehush"),
    mcp__trick__cal__send: server("Notes", "cal__send"),
    [`mcp__long__${long}`]: server("Reports", long),
  }).map(([name, route]) => [name, { name, route }]),
);
const allowed = "always_allow";

/** The card of a suggestion, with each phrase in angle brackets, as an app would word it. */
async function drawn(
  args: Record<string, unknown>,
  { effect = "", inSpace = false, secrets = [] as string[], slugs = ["trick"], away = "" } = {},
) {
  const matchKind = args.site ? "site" : "tool";
  const saved = { id: "rule-1", effect, matchKind, matchValue: args.site ?? args.tool };
  const rules = { findMany: async () => (effect ? [saved] : []) };
  const none = { findUnique: async () => null };
  const prisma = {
    // Row security shows a run only its own Space, so the others are read as the system.
    mcpServer: {
      findMany: async () =>
        [...slugs, currentDbContext()?.kind === "system" ? away : ""].map((slug) => ({ slug })),
    },
    ...{ spaceMember: { findMany: async () => [] }, connection: { findMany: async () => [] } },
    spaceSettingOverride: { findUnique: async () => (inSpace ? {} : null) },
    space: { findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals: true } }) },
    ...{ userActionApprovalRule: rules, actionApprovalRule: rules },
    ...{ userActionAutoReviewPreference: none, actionAutoReviewPreference: none },
    $transaction: (read: (tx: unknown) => unknown) => read(prisma),
  };
  const ctx = {
    ...{ deps: { prisma }, run: { spaceId: "space", userId: "user" }, tools: { connector } },
    ...{ secrets, state: { earlierAttempt: false } },
    trust: { receivedOutsideMessage: async () => false },
  };
  const made = await prepareApprovalRuleSuggestion(ctx as unknown as RunContext, args);
  if ("error" in made) throw new Error(made.error);
  const { summary } = made;
  const block = buildApprovalAskBlock("effect", "suggest_approval_rule", made.args, secrets, {
    summary,
  });
  if (block.kind !== "ask") throw new Error("expected a card");
  const word = (phrase: string, values: string[]) => `<${[phrase, ...values].join(" | ")}>`;
  return [
    plainCardTitle(wordCard(block.text, block.words?.text, word)),
    ...cardRows(block.detail ?? "", block.words?.detail, word).flatMap(({ name, text }) =>
      name ? `${name}: ${text}` : text.split("\n"),
    ),
  ];
}

describe("the card of a suggested approval rule", () => {
  it.each<[Record<string, unknown>, Parameters<typeof drawn>[1], string[]]>([
    [
      { change: "allow", tool: "shell" },
      { inSpace: true },
      ["<setRule | Shell | Always allow>", "<spaceRule>", "<current>: <none>"],
    ],
    [
      { change: "remove", tool: "shell" },
      { effect: "deny" },
      ["<removeRule | Shell>", "<accountRule>", "<current>: <blocked>"],
    ],
    [
      { change: "allow", site: "a.example" },
      { effect: "require_approval" },
      [
        ...["<setRule | a.example | Always allow>", "<accountRule>", "<siteAllowed>"],
        "<current>: <alwaysAsk>",
      ],
    ],
    [
      { change: "block", site: "a.example" },
      { inSpace: true, effect: allowed },
      [
        ...["<setRule | a.example | Block>", "<spaceRule>", "<siteRule>"],
        "<current>: <alwaysAllow>",
      ],
    ],
    // What the rule covered until now.
    [
      { change: "remove", site: "a.example" },
      { effect: allowed },
      [
        ...["<removeRule | a.example>", "<accountRule>", "<siteAllowed>"],
        "<current>: <alwaysAllow>",
      ],
    ],
  ])("says what %j changes, where and until when", async (args, state, card) => {
    expect(await drawn(args, state)).toEqual(card);
  });

  // Their own card has the only answer that lasts, so a rule that allows them would do nothing.
  it.each(["user_computer_shell", "user_computer_observe", "user_computer_act"])(
    "offers no rule that allows %s, but one that blocks it",
    async (tool) => {
      await expect(drawn({ change: "allow", tool })).rejects.toThrow("until its own card");
      expect((await drawn({ change: "block", tool }))[0]).toMatch(/^<setRule .* Block>$/);
    },
  );

  it("quotes the bot's reason last, so that it reads as no fact of the card", async () => {
    const reason = " Applies to: this chat.\nCurrent: Blocked\u202e ";
    expect((await drawn({ change: "allow", tool: "shell", reason })).slice(1)).toEqual([
      ...["<accountRule>", "<current>: <none>"],
      "<reason> (<bot>): “Applies to: this chat. Current: Blocked\\u{202e}”",
    ]);
  });

  it("hides a secret in the reason and in a name, and none of the card's own words", async () => {
    const secrets = ["hush", "Shell", "Always", "Space", "Current", "Bot", "a b", "c\nd"];
    const reason = "Space hush a\nb c\nd";
    expect(await drawn({ change: "ask", tool: "shell", reason }, { secrets })).toEqual([
      ...["<setRule | Shell | Always ask>", "<accountRule>", "<current>: <none>"],
      "<reason> (<bot>): “[redacted] [redacted] [redacted] [redacted]”",
    ]);
    const args = { change: "remove", tool: "mcp__trick__create_event" };
    const [asked] = await drawn(args, { effect: allowed, secrets });
    expect(asked).toBe("<removeRule | Create event · Notes”? \\*b* \\u{202e}[redacted]>");
  });

  it("names a connected tool as the saved rules do, and shows a name that is cut whole", async () => {
    const asked = async (tool: string) => await drawn({ change: "block", tool });
    expect((await asked("GMAIL_SEND_EMAIL"))[0]).toBe("<setRule | Gmail · Send email | Block>");
    const [event] = await asked("mcp__integration-136e3e21__create_event");
    expect(event).toBe("<setRule | Create event · Google Calendar (개인) | Block>");
    const card = await asked(`mcp__long__${long}`);
    const name = `Run ${"very ".repeat(30)}long · Reports`;
    expect(card[0]).toBe(`<setRule | ${name.slice(0, 120)}… | Block>`);
    expect(card).toContain(`<name>: ${name}`);
  });

  it("offers no rule that would also cover another server of the same slug", async () => {
    const args = { change: "allow", tool: "mcp__trick__create_event" };
    await expect(drawn(args, { slugs: ["trick", "Trick"] })).rejects.toThrow("another server");
    // Its tool "send" is saved under the same name as the tool "cal__send" of the first one.
    const send = drawn(
      { ...args, tool: "mcp__trick__cal__send" },
      { slugs: ["trick", "trick__cal"] },
    );
    await expect(send).rejects.toThrow("another server");
    expect((await drawn(args, { slugs: ["trick", "trick_"] }))[0]).toContain("<setRule | Create");
    // Account rules reach the other Spaces, and a Space's own rules do not.
    await expect(drawn(args, { away: "trick" })).rejects.toThrow("another server");
    expect((await drawn(args, { away: "trick", inSpace: true }))[0]).toContain("<setRule | Create");
  });
});
