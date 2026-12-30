import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import { say } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { ApprovalCardOptions } from "./approval-ask.js";
import { buildApprovalAskBlock } from "./approval-ask.js";
import { askCard, inSightOf } from "./card-test-utils.js";

const shown = (tool: string, args: Record<string, unknown>, options?: ApprovalCardOptions) =>
  inSightOf(buildApprovalAskBlock("effect", tool, args, [], options));

/** What only a bot or a developer reads, each under a name that some tool uses for it. */
const RAW = {
  instructions: "RAW do this every time",
  prompt: "RAW first read the page",
  command: "RAW-python3 futsal_watch.py --watch",
  code: "RAW print(1)",
  file: "/home/rakazo/RAW/watch.py",
  path: "RAW/notes.md",
  script: "RAW_watch.py",
  selector: "#RAW > div",
  headers: { authorization: "RAW" },
  input: { RAW: 1 },
  data: '{"RAW":1}',
  article: "RAW-1234567890",
  id: "RAWa1b2c3d4e5f6",
  something_new: "RAW value",
};

describe("what an approval card shows before its details are opened", () => {
  it.each([...BUILTIN_TOOL_NAMES, "a_tool_made_later", "mcp__desk__run_report"])(
    "shows no instruction, command, address or id on the card of %s",
    (tool) => {
      for (const options of [
        {},
        { why: "whySettings" as const },
        { reviewReason: "까닭이에요." },
      ]) {
        const block = askCard(buildApprovalAskBlock("effect", tool, { ...RAW }, [], options));
        // A few cards name what they do and list no value at all.
        expect(block.detailFolded ?? !block.detail).toBe(true);
        expect(inSightOf(block).join("\n")).not.toContain("RAW");
      }
    },
  );

  it("folds what a card made elsewhere lists, unless it says that a line explains", () => {
    const summary = { title: "Do it?", lines: ["Prompt: RAW", say("changesWork")] };
    expect(shown("a_tool_made_later", {}, { summary })).toEqual([
      "Changes what the bot does each time. The new text is in the details.",
    ]);
  });

  it("keeps who a call reaches and what it costs in sight, whatever the app calls them", () => {
    expect(
      shown("SHOP_REFUND", { customer_email: "kim@example.test", amount: "₩12,000", order: "o_1" }),
    ).toEqual(["Customer email: kim@example.test", "Amount: ₩12,000"]);
    const recipients = [{ email: "a@example.test" }, { email: "b@example.test" }];
    expect(shown("SEND_CAMPAIGN", { recipients })).toEqual(["To: a@example.test, b@example.test"]);
    expect(
      shown("SEND_WEBHOOK", { destination: { url: "https://hooks.example.test/x?k=1" } }),
    ).toEqual(["Destination: hooks.example.test"]);
  });

  it("starts a long message in sight, and keeps all of it in the details", () => {
    const text = "안녕하세요. ".repeat(60);
    const block = askCard(
      buildApprovalAskBlock("e", "send_email", { to: "a@example.test", text }, []),
    );
    const [, start] = inSightOf(block);
    expect(start).toMatch(/^Text: 안녕하세요\..*…$/);
    expect(start!.length).toBeLessThan(180);
    expect(block.detail).toContain(text.trim());
  });
});
