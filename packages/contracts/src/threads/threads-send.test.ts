import { describe, expect, it } from "vitest";
import { APPROVAL_REDO_NONCE_PREFIX, appContract } from "../index.js";
import { meetingTranscriptMessage } from "../meetings/meeting-transcript.prompt.js";
import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "./thread.js";
import { threadSendInput, threadSendWithRoutinesInput } from "./thread-send.js";
import { threadsRpc } from "./threads-rpc.js";

describe("threads.send input bounds", () => {
  it("counts the transcript wrapper and escaped speech against the message limit", () => {
    const fits = (meetingTranscript: string) =>
      threadSendInput.safeParse({ botId: "bot-1", expectedThreadId: "chat-1", meetingTranscript })
        .success;
    const limit = THREAD_MESSAGE_TEXT_MAX_LENGTH - meetingTranscriptMessage("").length;
    expect(fits("a".repeat(limit))).toBe(true);
    expect(fits("a".repeat(limit + 1))).toBe(false);
    expect(fits(`${"a".repeat(limit - 5)}&`)).toBe(true);
    expect(fits(`${"a".repeat(limit - 4)}&`)).toBe(false);
  });

  it("requires nonblank text or an attachment", () => {
    expect(threadSendInput.safeParse({ botId: "bot-1" }).success).toBe(false);
    expect(threadSendInput.safeParse({ botId: "bot-1", text: "  ", artifactIds: [] }).success).toBe(
      false,
    );
    expect(threadSendInput.safeParse({ botId: "bot-1", artifactIds: ["artifact-1"] }).success).toBe(
      true,
    );
  });
});

describe("threads.send shared text", () => {
  it("takes where the shared part starts only when the text has one", () => {
    const routines = { clientNonce: "n", routineIds: ["r"] };
    for (const [schema, rest] of [
      [threadSendInput, {}],
      [threadSendWithRoutinesInput, routines],
    ] as const) {
      const valid = (send: object) => schema.safeParse({ botId: "b", ...rest, ...send }).success;
      expect(valid({ text: "An article.", sharedFrom: 0 })).toBe(true);
      expect(valid({ text: "Look\n\nAn article.", sharedFrom: 6 })).toBe(true);
      expect(valid({ text: "Look  ", sharedFrom: 4 })).toBe(false);
      expect(valid({ text: "Look", sharedFrom: 40 })).toBe(false);
      expect(valid({ artifactIds: ["a"], sharedFrom: 0 })).toBe(false);
      expect(valid({ text: "Look", sharedFrom: -1 })).toBe(false);
    }
  });
});

it("refuses a message nonce only the server gives, wherever a client sends one", () => {
  const { answer, followUp, react, send, sendWithRoutines } = appContract.threads;
  const input = { botId: "bot-1", text: "Hi", routineIds: ["routine-1"], runId: "run-1" };
  const pressed = { messageId: "message-1", answer: "allow", reaction: "👍" };
  for (const procedure of [answer, followUp, react, send, sendWithRoutines]) {
    const accepts = (clientNonce: string) =>
      procedure["~orpc"].inputSchema!.safeParse({ ...input, ...pressed, clientNonce }).success;
    expect(accepts("nonce-1")).toBe(true);
    expect(accepts(`${APPROVAL_REDO_NONCE_PREFIX}effect-1`)).toBe(false);
  }
});

describe("threads.send screen sources", () => {
  const source = { app: "Mail", role: "message", label: "Invoice from Acme" } as const;

  it("counts a picked source as content and keeps it out of group sends", () => {
    expect(threadSendInput.safeParse({ botId: "bot-1", pointSources: [source] }).success).toBe(
      true,
    );
    expect(threadSendInput.safeParse({ groupId: "group-1", pointSources: [source] }).success).toBe(
      false,
    );
  });

  it("applies the same destination and crop checks with routines", () => {
    const input = { clientNonce: "nonce", routineIds: ["routine"], pointSources: [source] };
    expect(threadSendWithRoutinesInput.safeParse({ ...input, groupId: "group" }).success).toBe(
      false,
    );
    expect(
      threadSendWithRoutinesInput.safeParse({
        ...input,
        botId: "bot",
        pointSources: [{ ...source, role: "region", imageArtifactId: "other" }],
      }).success,
    ).toBe(false);
  });

  it("refuses a crop that is not an attachment of the same send", () => {
    const withCrop = { ...source, role: "region", imageArtifactId: "artifact-1" } as const;
    expect(
      threadSendInput.safeParse({ botId: "bot-1", text: "what is this", pointSources: [withCrop] })
        .success,
    ).toBe(false);
    expect(
      threadSendInput.safeParse({
        botId: "bot-1",
        text: "what is this",
        artifactIds: ["artifact-1"],
        pointSources: [withCrop],
      }).success,
    ).toBe(true);
  });
});

it("refuses a side chat where only the main chat can be meant, and nothing else it does not know", () => {
  const { clear, exportMarkdown, followUp, snooze } = threadsRpc.threads;
  for (const [procedure, fields] of [
    [clear, {}],
    [exportMarkdown, {}],
    [followUp, { text: "Go on" }],
    [snooze, { until: null }],
  ] as const) {
    const accepts = (input: object) =>
      procedure["~orpc"].inputSchema!.safeParse({ ...fields, ...input }).success;
    expect(accepts({ botId: "bot-1", sideThreadId: "side-1" })).toBe(false);
    expect(accepts({ botId: "bot-1", sideThreadId: undefined, fromAnOldApp: true })).toBe(true);
    expect(accepts({ groupId: "group-1" })).toBe(true);
  }
});
