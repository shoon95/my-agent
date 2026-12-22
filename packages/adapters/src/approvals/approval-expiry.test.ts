import { UNATTENDED_APPROVAL_EXPIRE_AFTER_MS } from "@rakazo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyRun } from "../runs/lifecycle/run-notifications.js";
import { InMemoryJobQueue } from "../runs/wakeups/in-memory-job-queue.js";
import {
  expireApprovalCard,
  notifyMissedApproval,
  scheduleApprovalExpiry,
} from "./approval-expiry.js";

const card = (status: "pending" | "answered" = "pending") => ({
  id: "message-1",
  threadId: "thread-1",
  blocks: [
    {
      kind: "ask",
      text: "Send it?",
      approvalEffectId: "effect-1",
      status,
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    },
  ],
});

function deps(runStatus: string, messages = [card()]) {
  const answerRunInput = vi.fn(async () => true);
  const enqueue = vi.fn(async (..._job: unknown[]) => undefined);
  return {
    answerRunInput,
    enqueue,
    deps: {
      prisma: {
        run: {
          findUnique: vi.fn(async () => ({
            status: runStatus,
            spaceId: "space-1",
            userId: "user-1",
          })),
        },
        message: { findMany: vi.fn(async () => messages) },
      },
      events: { answerRunInput },
      jobs: { enqueue },
    } as never,
  };
}

describe("scheduleApprovalExpiry", () => {
  it("schedules the end of a card an unattended run posts", async () => {
    const enqueueIn = vi.fn(async () => undefined);
    await scheduleApprovalExpiry(
      { enqueueIn } as never,
      "tx" as never,
      { trigger: "routine", runId: "run-1", effectId: "effect-1" },
      1_000,
    );
    expect(enqueueIn).toHaveBeenCalledExactlyOnceWith("tx", {
      name: "approval.expire",
      payload: { runId: "run-1", effectId: "effect-1" },
      availableAt: new Date(1_000 + UNATTENDED_APPROVAL_EXPIRE_AFTER_MS),
      replaceKey: "approval.expire:effect-1",
    });
  });

  it("waits as long as the deployment configures", async () => {
    vi.stubEnv("UNATTENDED_APPROVAL_EXPIRE_AFTER_MS", "7200000");
    const enqueueIn = vi.fn(async () => undefined);
    await scheduleApprovalExpiry(
      { enqueueIn } as never,
      "tx" as never,
      { trigger: "routine", runId: "run-1", effectId: "effect-1" },
      1_000,
    );
    expect(enqueueIn).toHaveBeenCalledExactlyOnceWith("tx", {
      name: "approval.expire",
      payload: { runId: "run-1", effectId: "effect-1" },
      availableAt: new Date(1_000 + 7_200_000),
      replaceKey: "approval.expire:effect-1",
    });
    vi.unstubAllEnvs();
  });

  it("keeps the default when the configured value is not a usable span", async () => {
    vi.stubEnv("UNATTENDED_APPROVAL_EXPIRE_AFTER_MS", "soon");
    const enqueueIn = vi.fn(async () => undefined);
    await scheduleApprovalExpiry(
      { enqueueIn } as never,
      "tx" as never,
      { trigger: "routine", runId: "run-1", effectId: "effect-1" },
      1_000,
    );
    expect(enqueueIn).toHaveBeenCalledExactlyOnceWith("tx", {
      name: "approval.expire",
      payload: { runId: "run-1", effectId: "effect-1" },
      availableAt: new Date(1_000 + UNATTENDED_APPROVAL_EXPIRE_AFTER_MS),
      replaceKey: "approval.expire:effect-1",
    });
    vi.unstubAllEnvs();
  });

  it("leaves a card in a chat someone is in open", async () => {
    const enqueueIn = vi.fn(async () => undefined);
    await scheduleApprovalExpiry({ enqueueIn } as never, "tx" as never, {
      trigger: "user",
      runId: "run-1",
      effectId: "effect-1",
    });
    expect(enqueueIn).not.toHaveBeenCalled();
  });
});

describe("expireApprovalCard", () => {
  it("answers a card still waiting as expired and wakes the run", async () => {
    const { deps: d, answerRunInput, enqueue } = deps("waiting_input");
    await expireApprovalCard(d, { runId: "run-1", effectId: "effect-1" });
    expect(answerRunInput).toHaveBeenCalledExactlyOnceWith({
      spaceId: "space-1",
      threadId: "thread-1",
      runId: "run-1",
      messageId: "message-1",
      answeredByUserId: "user-1",
      answer: "deny",
      expired: true,
    });
    expect(enqueue.mock.calls).toMatchObject([
      [{ name: "approval.missed", payload: { runId: "run-1", messageId: "message-1" } }],
      [{ name: "run.continue" }],
    ]);
  });

  it("does nothing once the card was answered or the run moved on", async () => {
    for (const [status, messages] of [
      ["waiting_input", [card("answered")]],
      ["running", [card()]],
    ] as const) {
      const { deps: d, answerRunInput, enqueue } = deps(status, [...messages]);
      await expireApprovalCard(d, { runId: "run-1", effectId: "effect-1" });
      expect(answerRunInput).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    }
  });
});

describe("notifyMissedApproval", () => {
  const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000);
  let queue: InMemoryJobQueue;
  beforeEach(() => {
    vi.useFakeTimers();
    queue = new InMemoryJobQueue();
  });
  afterEach(async () => {
    await queue.close();
    vi.useRealTimers();
  });

  /** A run whose card just expired, with the job queue, the run's own alerts and the sends real. */
  async function expired({ trigger = "routine", locale = "en", notifyOnFinish = true } = {}) {
    const run = {
      id: "run-1",
      status: "waiting_input",
      completedAt: null as Date | null,
      updatedAt: new Date(),
      spaceId: "space-1",
      userId: "user-1",
      botId: "bot-1",
      threadId: "thread-1",
      trigger,
      bot: { name: "Orders", archivedAt: null as Date | null },
    };
    const bot = { id: "bot-1", name: "Orders", color: "ink", avatarSet: "", notifyOnFinish };
    const message = card();
    const ask = message.blocks[0]! as Record<string, unknown>;
    const send = vi.fn(async (_notice: { title: string; body: string }) => undefined);
    const publishChatAlert = vi.fn(async () => undefined);
    const deps = {
      prisma: {
        run: { findUnique: async () => run, findFirst: async () => ({ bot, thread: {} }) },
        message: { findMany: async () => [message], findUnique: async () => message },
        user: { findUnique: async () => ({ locale }) },
        spaceMember: { findMany: async () => [{ userId: "user-1" }] },
      },
      events: {
        answerRunInput: async () => {
          Object.assign(ask, { status: "answered", expired: true });
          run.status = "running";
          return true;
        },
        publishChatAlert,
      },
      jobs: queue,
      notifications: { send },
    } as never;
    await queue.start({
      "run.continue": async () => undefined,
      "approval.missed": (payload: Parameters<typeof notifyMissedApproval>[1]) =>
        notifyMissedApproval(deps, payload),
    } as never);
    const expire = () => expireApprovalCard(deps, { runId: "run-1", effectId: "effect-1" });
    await expire();
    return {
      send,
      publishChatAlert,
      ask,
      archive: () => Object.assign(run.bot, { archivedAt: new Date() }),
      /** Another card of the same run waits and expires. */
      expireAgain: async () => {
        Object.assign(ask, { status: "pending", expired: undefined });
        run.status = "waiting_input";
        await expire();
      },
      end: (status: string) => Object.assign(run, { status, completedAt: new Date() }),
      alert: () =>
        notifyRun(deps, run, {
          kind: "completion",
          title: "Orders finished",
          body: "Done.",
          botId: "bot-1",
          threadId: "thread-1",
        }),
    };
  }
  const titles = (send: Awaited<ReturnType<typeof expired>>["send"]) =>
    send.mock.calls.map(([notice]) => notice.title);

  it.each(["routine", "webhook", "bot_message", "spawn"])(
    "leaves a %s run that alerted the person at that one alert",
    async (trigger) => {
      const { send, end, alert } = await expired({ trigger });
      end("completed");
      await alert();
      await minutes(30);
      expect(titles(send)).toEqual(["Orders finished"]);
    },
  );

  it.each(["completed", "failed", "cancelled", "waiting_input"])(
    "tells once of a run that ended %s without an alert, however long it worked",
    async (status) => {
      const { send, end } = await expired();
      await minutes(45);
      expect(send).not.toHaveBeenCalled();
      end(status);
      await minutes(1);
      expect(send).not.toHaveBeenCalled();
      await minutes(30);
      expect(titles(send)).toEqual(["Orders approval expired"]);
    },
  );

  it("tells once when the run's own alert could not be sent, or two cards expired", async () => {
    const lost = await expired();
    lost.send.mockRejectedValueOnce(new Error("push down"));
    lost.end("completed");
    await lost.alert();
    await minutes(30);
    expect(titles(lost.send)).toEqual(["Orders finished", "Orders approval expired"]);

    const two = await expired();
    await two.expireAgain();
    two.end("completed");
    await minutes(30);
    expect(two.send).toHaveBeenCalledOnce();
  });

  it("pushes again until a push arrives, and alerts open apps only the first time", async () => {
    const { send, publishChatAlert, end } = await expired();
    send
      .mockRejectedValueOnce(new Error("push down"))
      .mockRejectedValueOnce(new Error("push down"));
    end("completed");
    await minutes(24 * 60);
    expect(send).toHaveBeenCalledTimes(3);
    expect(publishChatAlert).toHaveBeenCalledOnce();
  });

  it("queues the next push before it sends, so a server that stops while sending loses none", async () => {
    const { send, end } = await expired();
    const queued: unknown[] = [];
    send.mockImplementation(async () => {
      const next = queue.keyedJob("approval.missed:run-1")?.availableAt;
      queued.push(next && next.getTime() - Date.now());
    });
    end("completed");
    await minutes(30);
    expect(queued).toEqual([60_000]);
    expect(queue.keyedJob("approval.missed:run-1")).toBeUndefined();
  });

  it("gives up on a push that keeps failing within half an hour", async () => {
    const { send, publishChatAlert, end } = await expired();
    send.mockRejectedValue(new Error("rejected"));
    end("completed");
    await minutes(4 + 30);
    expect(send).toHaveBeenCalledTimes(4);
    expect(queue.keyedJob("approval.missed:run-1")).toBeUndefined();
    await minutes(7 * 24 * 60);
    expect(send).toHaveBeenCalledTimes(4);
    expect(publishChatAlert).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "the person asked for the action again",
      (run: { ask: object }) => Object.assign(run.ask, { redone: true }),
    ],
    ["the bot was archived", (run: { archive: () => unknown }) => run.archive()],
  ])("says nothing once %s", async (_reason, settle) => {
    const run = await expired();
    settle(run);
    run.end("completed");
    await minutes(30);
    expect(run.send).not.toHaveBeenCalled();
    expect(run.publishChatAlert).not.toHaveBeenCalled();
  });

  it("queues no push again when the chat's notifications are off", async () => {
    const { send, end } = await expired({ notifyOnFinish: false });
    end("completed");
    await minutes(4);
    expect(send).not.toHaveBeenCalled();
    expect(queue.keyedJob("approval.missed:run-1")).toBeUndefined();
  });

  it("speaks the person's language and names only the bot", async () => {
    const { send, end } = await expired({ trigger: "tickets", locale: "ko-KR" });
    end("completed");
    await minutes(30);
    expect(send.mock.calls[0]![0]).toMatchObject({
      kind: "help",
      title: "Orders 승인 시간 지남",
      body: "승인 시간이 지나 하지 않았어요.",
      botId: "bot-1",
      threadId: "thread-1",
    });
    expect(JSON.stringify(send.mock.calls)).not.toContain("Send it?");
  });
});
