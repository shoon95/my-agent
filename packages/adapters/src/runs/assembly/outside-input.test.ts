import { meetingTranscriptMessage } from "@rakazo/contracts";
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
      },
      prompt,
      peer,
    );
  return { findMany, check };
}

describe("inputIsOutside", () => {
  it("counts a webhook's text, a meeting transcript and what a routine watched", async () => {
    const { check, findMany } = sent(READ);
    await expect(check("webhook")).resolves.toBe(true);
    await expect(check("routine", `Tell me.\n${ROUTINE_APP_DATA_NOTE}`)).resolves.toBe(true);
    await expect(check("user", meetingTranscriptMessage("Hi"))).resolves.toBe(true);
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
    expect(read.findMany.mock.calls.map(([query]) => query.where)).toEqual([
      { runId: "helper-run" },
      { id: "sent-1" },
      { id: "source-1" },
    ]);
    const own = sent(null, JSON.stringify({ steps: [] }));
    await expect(own.check(HELPER_RESULT_TRIGGER)).resolves.toBe(false);
    await expect(own.check("bot_message", "", peer)).resolves.toBe(false);
  });
});

it("marks the messages that woke the bot by the same rule", async () => {
  const text = (value: string) => ({ kind: "text", text: value });
  const sender = { fromBotId: "bot-2", fromBotName: "Relay", hop: 1 };
  const told = { kind: "bot_message_received", text: "Hi", ...sender };
  const messages = [
    { id: "webhook", role: "user", blocks: [{ kind: "delivery" }, text("New issue")] },
    { id: "schedule", role: "user", blocks: [{ kind: "delivery" }, text("Tell me.")] },
    { id: "watch", role: "user", blocks: [{ kind: "delivery" }, text(ROUTINE_APP_DATA_NOTE)] },
    { id: "told", role: "user", blocks: [{ ...told, returnToMessageId: "read" }] },
    { id: "told-own", role: "user", blocks: [{ ...told, returnToMessageId: "own" }] },
    { id: "owner", role: "user", blocks: [text("Hello.")] },
  ];
  const schedules = [{ sourceMessageId: "schedule" }, { sourceMessageId: "watch" }];
  const sentAs = { read: READ, own: null };
  const rows = Object.entries(sentAs).map(([id, toolHistory]) => ({ id, toolHistory }));
  const prisma = {
    run: { findMany: async () => schedules },
    message: { findMany: async () => rows },
  };
  await expect(outsideWakeMessages(prisma as never, messages)).resolves.toEqual(
    new Set(["webhook", "watch", "told"]),
  );
});
