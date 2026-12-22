import { meetingTranscriptMessage, sharedTextNote } from "@rakazo/contracts";
import { HELPER_RESULT_TRIGGER } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { ROUTINE_APP_DATA_NOTE } from "../../routines/routine-watch.prompt.js";
import { inputIsOutside, outsideWakeMessages } from "./outside-input.js";

const READ = JSON.stringify({ steps: [], readOutside: true });

function sent(...toolHistory: (string | null)[]) {
  const findMany = vi.fn(async (_query: { where: object }) =>
    toolHistory.map((stored) => ({ toolHistory: stored })),
  );
  const check = (trigger: string, prompt = "", peer?: { returnToMessageId?: string }) =>
    inputIsOutside(
      { message: { findMany } } as never,
      {
        trigger,
        delegatedFromRunId: trigger === HELPER_RESULT_TRIGGER ? "helper-run" : null,
        sourceMessageId: "source-1",
        threadId: "chat-1",
      },
      prompt,
      peer,
    );
  return { findMany, check };
}

describe("inputIsOutside", () => {
  it("counts a webhook's text, a meeting transcript, shared text and what a routine watched", async () => {
    const { check, findMany } = sent(READ);
    await expect(check("webhook")).resolves.toBe(true);
    await expect(check("routine", `Tell me.\n${ROUTINE_APP_DATA_NOTE}`)).resolves.toBe(true);
    await expect(check("user", meetingTranscriptMessage("Hi"))).resolves.toBe(true);
    await expect(check("user", `Look:\n\n${sharedTextNote("Hi")}`)).resolves.toBe(true);
    await expect(check("routine", "Tell me.")).resolves.toBe(false);
    await expect(check("user", "Hello.")).resolves.toBe(false);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("counts what a helper or another bot sends only when its run read outside content", async () => {
    const peer = { returnToMessageId: "sent-1" };
    const read = sent(null, READ);
    await expect(read.check(HELPER_RESULT_TRIGGER)).resolves.toBe(true);
    await expect(read.check("bot_message", "", peer)).resolves.toBe(true);
    // The bot a group's stage was handed to starts from the message that hands over.
    await expect(read.check("follow_up")).resolves.toBe(true);
    // A new bot's first run reads no history, only the task its chat begins with.
    await expect(read.check("spawn")).resolves.toBe(true);
    expect(read.findMany.mock.calls.map(([query]) => query.where)).toEqual([
      { runId: "helper-run" },
      { id: "sent-1" },
      { id: "source-1" },
      { threadId: "chat-1" },
    ]);
    const own = sent(null, JSON.stringify({ steps: [] }));
    await expect(own.check(HELPER_RESULT_TRIGGER)).resolves.toBe(false);
    await expect(own.check("bot_message", "", peer)).resolves.toBe(false);
    await expect(own.check("spawn")).resolves.toBe(false);
  });

  it("counts a message from an agent in another Space, which names no message it was sent as", async () => {
    await expect(sent(null).check("bot_message", "", {})).resolves.toBe(true);
  });
});

it("marks the messages that woke the bot by the same rule", async () => {
  const text = (value: string) => ({ kind: "text", text: value });
  const sender = { fromBotId: "bot-2", fromBotName: "Relay", hop: 1 };
  const told = { kind: "bot_message_received", text: "Hi", ...sender };
  const from = { provider: "whatsapp", fromAddress: "+1", fromLabel: "Kim" };
  const channel = { ...from, channelId: "c", text: "Hi", hop: 0 };
  const messages = [
    { id: "webhook", role: "user", blocks: [{ kind: "delivery" }, text("New issue")] },
    { id: "schedule", role: "user", blocks: [{ kind: "delivery" }, text("Tell me.")] },
    { id: "watch", role: "user", blocks: [{ kind: "delivery" }, text(ROUTINE_APP_DATA_NOTE)] },
    { id: "told", role: "user", blocks: [{ ...told, returnToMessageId: "read" }] },
    { id: "told-own", role: "user", blocks: [{ ...told, returnToMessageId: "own" }] },
    { id: "told-elsewhere", role: "user", blocks: [told] },
    { id: "channel", role: "user", blocks: [{ kind: "channel_message", ...channel }] },
    { id: "guest", role: "user", blocks: [text("Hi from Slack.")] },
    { id: "shared", role: "user", blocks: [text("Look:"), { ...text("Hi"), shared: true }] },
    { id: "owner", role: "user", blocks: [text("Hello.")] },
  ];
  const schedules = [{ sourceMessageId: "schedule" }, { sourceMessageId: "watch" }];
  const sentAs = { read: READ, own: null };
  const rows = Object.entries(sentAs).map(([id, toolHistory]) => ({ id, toolHistory }));
  const prisma = {
    run: { findMany: async () => schedules },
    message: { findMany: async () => rows },
    externalConversation: { findUnique: async () => ({ userId: "user-1", botId: "bot-1" }) },
    externalMessage: {
      findMany: async () => [
        { threadMessageId: "guest", senderId: "U2", senderIsBot: false },
        { threadMessageId: "owner", senderId: "U1", senderIsBot: false },
      ],
    },
    messagingInstallation: { findUnique: async () => null },
    messagingIdentity: { findMany: async () => [{ address: "U1" }] },
  };
  const always = ["webhook", "watch", "told", "told-elsewhere", "channel", "shared"];
  await expect(outsideWakeMessages(prisma as never, messages, null)).resolves.toEqual(
    new Set(always),
  );
  await expect(outsideWakeMessages(prisma as never, messages, "team-chat")).resolves.toEqual(
    new Set([...always, "guest"]),
  );
});
