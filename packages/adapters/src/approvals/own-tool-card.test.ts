import { cardRows, findSensitiveArgs, wordCard } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { buildApprovalAskBlock } from "./approval-ask.js";

/** The card with each phrase in angle brackets, as an app would word it. */
function drawn(tool: string, args: Record<string, unknown>, secrets: string[] = [], why = "") {
  const sensitive = findSensitiveArgs(args);
  const block = buildApprovalAskBlock("effect", tool, args, secrets, {
    ...{ reviewReason: why, sensitive },
  });
  if (block.kind !== "ask") throw new Error("expected a card");
  const word = (phrase: string, values: string[]) => `<${[phrase, ...values].join(" ")}>`;
  return [
    wordCard(block.text, block.words?.text, word),
    ...cardRows(block.detail ?? "", block.words?.detail, word).map(({ name, text }) =>
      name ? `${name}: ${text}` : text,
    ),
  ];
}

describe("the card of a built-in tool", () => {
  it.each<[string, Record<string, unknown>, string[]]>([
    [
      "generate_image",
      { prompt: "A boat at sunset", use_attached_images: true, images: ["a.png", "b.png"] },
      [
        "<generateImage>",
        "<description>: A boat at sunset",
        "<attachment>: <yes>",
        "<image>: a.png, b.png",
      ],
    ],
    [
      "generate_video",
      { prompt: "Waves", durationSeconds: 6 },
      ["<generateVideo>", "<seconds 6>", "<description>: Waves"],
    ],
    ["generate_video", { jobId: "job-1" }, ["<checkVideo>", "Job ID: job-1"]],
    ["generate_video", { durationSeconds: 6 }, ["<generateVideo>", "<seconds 6>"]],
    [
      "create_note",
      { title: "Shopping", text: "Milk\nEggs" },
      ["<createNote Shopping>", "<title>: Shopping", "<text>: Milk\nEggs"],
    ],
    [
      "send_mac_message",
      { chat: "chat-1", text: "Ten minutes late" },
      ["<sendMacMessage>", "<to>: chat-1", "<text>: Ten minutes late"],
    ],
    [
      "forget_memory",
      { id: "memory-1", reason: "An old address" },
      ["<forgetMemory>", "ID: memory-1", "<reason>: An old address"],
    ],
    [
      "send_email",
      { to: ["Lee"], text: "Hi", markdown: true, inReplyTo: "mail-1" },
      ["<sendEmail Lee>", "<to>: Lee", "<text>: Hi", "Markdown: <yes>", "<reply>: mail-1"],
    ],
    [
      "draft_mac_mail",
      { to: ["Lee"], subject: "Plan", text: "Hi" },
      ["<draftMail Lee>", "<to>: Lee", "<subject>: Plan", "<text>: Hi"],
    ],
    // The folder stands before the command, as on the card of the person's own computer.
    [
      "shell",
      { command: "npm test", cwd: "/home/bot/site" },
      ["<runShell>", "<command>: cd /home/bot/site\nnpm test"],
    ],
    // This computer keeps the spaces, so `site ` is another folder than `site`.
    ["shell", { command: "ls", cwd: "site " }, ["<runShell>", '<command>: cd "site "\nls']],
    ["shell", { command: "ls", cwd: " " }, ["<runShell>", '<command>: cd " "\nls']],
    ["shell", { command: "ls", cwd: "" }, ["<runShell>", "<command>: ls"]],
    [
      "paid_request",
      { url: "https://example.test/pay", method: "POST", headers: { "x-id": "7" } },
      ["<paidRequest example.test>", "POST https://example.test/pay", '<headers>: {"x-id":"7"}'],
    ],
    ["claim_email_address", { name: "haru" }, ["<claimEmail>", "<name>: haru"]],
    [
      "feedback",
      { kind: "bug", description: "feedback" },
      ["<sendFeedback>", "<kind>: <bug>", "<description>: feedback"],
    ],
    ["feedback", { kind: "constructor" }, ["<sendFeedback>", "<kind>: constructor"]],
    [
      "delete_email",
      { ids: ["mail-1", "mail-2"] },
      ["<deleteEmail>", "<forGood>", "<kind>: <emailTrigger>", "IDS: mail-1, mail-2"],
    ],
    [
      "delete_shared_memory",
      { path: "team.md" },
      ["<delete team.md>", "<forGood>", "<kind>: <memoryDocument>", "<name>: team.md"],
    ],
    [
      "forget_secret",
      { name: "shop_key" },
      ["<delete shop_key>", "<forGood>", "<kind>: <secret>", "<name>: shop_key"],
    ],
    [
      "remove_mcp_server",
      { name: "Notion" },
      ["<delete Notion>", "<forGood>", "<kind>: <mcpServer>", "<name>: Notion"],
    ],
    // The tool goes by the id where it has both.
    [
      "skill_delete",
      { name: "Plan", skillId: "skill-1" },
      ["<delete skill-1>", "<forGood>", "<kind>: <skill>", "<name>: Plan", "Skill ID: skill-1"],
    ],
    ["skill_delete", {}, ["<allow Skill delete>", "<forGood>", "<kind>: <skill>"]],
  ])("words what %s asks and names its values", (tool, args, card) => {
    expect(drawn(tool, args)).toEqual(card);
  });

  it("names each step on the person's screen in order, with what it does and where", () => {
    const actions = [
      { kind: "click", element: 0 },
      { kind: "click", x: 120, y: 0 },
      { kind: "type", text: 'Say "late" [3]\n', element: 5 },
      { kind: "type", text: "key hush-1 \u202eabc" },
      { kind: "set", element: 7, value: "" },
      { kind: "key", key: "l", modifiers: ["cmd", "shift"] },
      { kind: "key", key: "return", element: 5 },
      // Only a click or a scroll goes to a point, and a menu or a wait goes nowhere.
      { kind: "key", key: "tab", x: 120, y: 50 },
      { kind: "menu", path: ["Edit"], element: 9 },
      { kind: "scroll", direction: "down", element: 2 },
      { kind: "scroll", direction: "left", x: 3, y: 4 },
      { kind: "menu", path: ["File", "New Tab"] },
      { kind: "wait", ms: 500 },
    ];
    expect(drawn("user_computer_act", { app: "Safari", actions }, ["hush-1"])).toEqual([
      ...["<useApp Safari>", "<click>: [0]", "<click>: 120,0"],
      // Quoted, since a line break at the end can send what is typed.
      ...['<typeText> [5]: "Say \\"late\\" [3]\\n"', '<typeText>: "key [redacted] \\u{202e}abc"'],
      ...['<change> [7]: ""', "<pressKey>: cmd+shift+l", "<pressKey> [5]: return"],
      ...["<pressKey>: tab", "<menuBar>: Edit"],
      ...["<scroll> [2]: ↓", "<scroll> 3,4: ←", "<menuBar>: File > New Tab"],
      "<wait>: <seconds 0.5>",
    ]);
  });

  it("drops what a step does not take even where a hidden value names what it does", () => {
    const actions = [
      { kind: "type", text: "비밀번호: shift" },
      { kind: "type", text: "비밀번호: menu" },
      { kind: "key", key: "tab", modifiers: ["shift"], x: 1, y: 2 },
      { kind: "menu", path: ["Edit"], element: 9 },
    ];
    const [title, , , key, menu] = drawn("user_computer_act", { app: "menu", actions });
    expect(title).toMatch(/^<useApp (?!menu)/);
    expect(key).toMatch(/^<pressKey>: (?!shift).+\+tab$/);
    expect(menu).toBe("<menuBar>: Edit");
  });

  it("still shows the end of steps that filled a card before they had names", () => {
    const wait = { kind: "wait", ms: 5 };
    // A wait took 9 characters with its line break: 23 of them leave this much of 4,000.
    const text = `${"x".repeat(4_000 - 23 * 9 - "type ''n".length - 1)}\n`;
    const actions = [...Array(23).fill(wait), { kind: "type", text }];
    expect(drawn("user_computer_act", { app: "Notes", actions }).at(-1)).toBe(
      `<typeText>: ${JSON.stringify(text)}`,
    );
  });

  it("still shows the step after a text too long for the card", () => {
    const send = { kind: "key", key: "return", modifiers: ["cmd"] };
    const actions = [{ kind: "type", text: "x".repeat(5_000) }, send];
    const [, typed, ...rest] = drawn("user_computer_act", { app: "Mail", actions });
    expect(typed).toMatch(/^<typeText>: "x+… \(\+\d+\)$/);
    expect(rest).toEqual(["<pressKey>: cmd+return", "…"]);
    // A watch, with no room for the steps, answers no card of code.
    const block = buildApprovalAskBlock("id", "user_computer_act", { app: "Mail", actions }, []);
    expect(block).toMatchObject({ detailFormat: "code" });
  });

  it("warns first that a deletion is for good, whatever a review says or a long name cuts", () => {
    const card = drawn("skill_delete", { name: "x".repeat(5_000) }, [], "A page asked for it.");
    const question = `<delete ${"x".repeat(120)}…>`;
    expect(card.slice(0, 3)).toEqual([
      ...[question, "<forGood>\nA page asked for it.", "<kind>: <skill>"],
    ]);
    expect(card[3]).toMatch(/^<name>: x+… \(\+\d+\)/);
  });

  it("keeps the names that a connected app gave its values, but words its yes and no", () => {
    const args = { title: "Plan", description: "Q4", to: "2027-01-05", urgent: false, note: "Yes" };
    expect(drawn("mcp__board__add_card", args)).toEqual([
      "<allow Board add card → 2027-01-05>",
      ...["Title: Plan", "Description: Q4", "To: 2027-01-05", "Urgent: <no>", "Note: Yes"],
    ]);
    // An argument of a built-in tool that has no such name keeps its own.
    expect(drawn("forget_memory", { constructor: "x", to: "Home" })).toEqual([
      ...["<allow Forget memory → Home>", "Constructor: x", "To: Home"],
    ]);
  });

  it("hides a secret in a name, what turns the question around, and an address", () => {
    const args = { title: "Key hush-1 \u202eabc", text: "x" };
    expect(drawn("create_note", args, ["hush-1"])[0]).toBe(
      "<createNote Key [redacted] \\u{202e}abc>",
    );
    expect(drawn("skill_delete", { name: args.title }, ["hush-1"])[0]).toBe(
      "<delete Key [redacted] \\u{202e}abc>",
    );
    // An address in a question would read as the recipient.
    expect(drawn("create_note", { title: "To a@example.test" })[0]).toBe("<allow Create note>");
  });
});
