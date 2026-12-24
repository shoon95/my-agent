import { cardRows, wordCard } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { buildApprovalAskBlock } from "./approval-ask.js";

/** The card with each phrase in angle brackets, as an app would word it. */
function drawn(tool: string, args: Record<string, unknown>, secrets: string[] = []) {
  const block = buildApprovalAskBlock("effect", tool, args, secrets);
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
    [
      "generate_video",
      { jobId: "job-1", prompt: "Waves" },
      ["<generateVideo>", "Job ID: job-1", "<description>: Waves"],
    ],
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
      ["<allow Draft mac mail → Lee>", "<to>: Lee", "<subject>: Plan", "<text>: Hi"],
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
  ])("words what %s asks and names its values", (tool, args, card) => {
    expect(drawn(tool, args)).toEqual(card);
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

  it("hides a secret in a note's title, what turns the question around, and an address", () => {
    const args = { title: "Key hush-1 \u202eabc", text: "x" };
    expect(drawn("create_note", args, ["hush-1"])[0]).toBe(
      "<createNote Key [redacted] \\u{202e}abc>",
    );
    // An address in a question would read as the recipient.
    expect(drawn("create_note", { title: "To a@example.test" })[0]).toBe("<allow Create note>");
  });
});
