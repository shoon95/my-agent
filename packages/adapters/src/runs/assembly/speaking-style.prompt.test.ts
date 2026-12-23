import { SpeakingStyleSchema } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { runSpeaksToUser, speakingStyleInstruction } from "./speaking-style.prompt.js";

it("words only a chosen style, and never over the instructions or in writing for others", () => {
  for (const stored of ["default", "", "shouty", null, undefined])
    expect(speakingStyleInstruction(stored)).toBeUndefined();
  const chosen = SpeakingStyleSchema.options
    .slice(1)
    .map((style) => speakingStyleInstruction(style)!);
  expect(new Set(chosen).size).toBe(3);
  for (const instruction of chosen) {
    expect(instruction).toContain("Only the wording changes");
    expect(instruction).toContain("Never use this style in emails, drafts, documents, code");
    expect(instruction).toMatch(/instructions or the user ask for another way .* that wins\.$/);
  }
  expect(speakingStyleInstruction("polite")).toContain("never in 반말");
  expect(speakingStyleInstruction("casual")).toContain("use 반말, never 존댓말");
});

it("speaks to the user in their own chat, not to another bot or where others read", () => {
  const own = { nonOwnerChatRun: false, conversationThread: { externalConversationId: null } };
  const speaks = ["user", "resume", "routine", "webhook", "messaging"];
  for (const trigger of speaks) expect(runSpeaksToUser(trigger, own), trigger).toBe(true);
  for (const trigger of ["bot_message", "helper", "tickets"])
    expect(runSpeaksToUser(trigger, own), trigger).toBe(false);
  expect(runSpeaksToUser("messaging", { ...own, nonOwnerChatRun: true })).toBe(false);
  const channel = { externalConversationId: "channel" };
  expect(runSpeaksToUser("user", { ...own, conversationThread: channel })).toBe(false);
});
