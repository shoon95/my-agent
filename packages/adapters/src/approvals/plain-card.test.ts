import { BUILTIN_TOOL_NAMES, isBuiltinToolName } from "@rakazo/contracts";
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
        // What a bot is told to do is not in the details either.
        if (isBuiltinToolName(tool)) expect(block.detail ?? "").not.toContain(RAW.instructions);
      }
    },
  );

  it("folds what a card made elsewhere lists, unless it says that a line explains", () => {
    const summary = { title: "Do it?", lines: ["Prompt: RAW", say("changesWork")] };
    expect(shown("a_tool_made_later", {}, { summary })).toEqual([
      "Changes what the bot does each time.",
    ]);
  });

  it("keeps who a call reaches and what it costs in sight, whatever the app calls them", () => {
    expect(
      shown("SHOP_REFUND", { customer_email: "kim@example.test", amount: "₩12,000", order: "o_1" }),
    ).toEqual(["Customer email: kim@example.test", "Amount: ₩12,000"]);
    expect(shown("SHOP_REFUND", { amount: 1000000, order_id: 10000001 })).toEqual([
      "Amount: 1000000",
    ]);
    const recipients = [{ email: "a@example.test" }, { email: "b@example.test" }];
    expect(shown("SEND_CAMPAIGN", { recipients })).toEqual(["To: a@example.test, b@example.test"]);
    expect(
      shown("SEND_WEBHOOK", { destination: { url: "https://hooks.example.test/x?k=1" } }),
    ).toEqual(["Destination: hooks.example.test"]);
  });

  it("shows a subject in brackets and a message that starts with a link as written", () => {
    const subject = "[공지] 내일 회의 안내 [수정]";
    const text = "https://example.test/a 여기서 봐요";
    const card = shown("send_email", { to: "a@example.test", subject, text });
    expect(card).toContain(`Subject: ${subject}`);
    expect(card).toContain(`Text: ${text}`);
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

  it("keeps addresses and names from code out of the reason that a model wrote", () => {
    const why = "whyUnsure" as const;
    const reason = (reviewReason: string) => shown("run_command", {}, { why, reviewReason });
    expect(reason("https://files.example.test/a/run?id=1 에서 받은 것을 실행하려고 해요.")).toEqual(
      ["files.example.test 에서 받은 것을 실행하려고 해요."],
    );
    expect(reason("kim_lee@example.test 로 보내라는 말씀이 없었어요.")).toEqual([
      "kim_lee@example.test 로 보내라는 말씀이 없었어요.",
    ]);
    for (const raw of ["watch.py를", "/home/rakazo/a 를", "schedule_update를", "a1b2c3d4e5f6g7을"])
      expect(reason(`${raw} 실행하려고 해요.`).join()).not.toContain("실행하려고");
    expect(reason("watch.py를 실행하려고 해요.")).toHaveLength(1);
  });
});
