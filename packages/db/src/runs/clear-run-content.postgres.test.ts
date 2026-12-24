import { randomUUID } from "node:crypto";
import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { contentEncryptionStatus } from "../encryption/content-migration.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { clearThread } from "../threads/events.js";
import { createThreadMessage } from "../threads/messages.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("what a cleared chat's runs kept of it (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let chat: { userId: string; spaceId: string; botId: string; threadId: string };
  /** Said in the chat, or read by a tool for it. */
  let said: string;

  beforeAll(() => {
    // In plaintext, so SQL finds what is left.
    db = createDb(databaseUrl!, { encryptContent: false });
    prisma = asSystem(db.prisma);
  });
  beforeEach(async () => {
    const { userId, spaceId, botId, threadId } = await provisionMessagingIdentity(prisma, {
      provider: "email",
      address: `clear-${randomUUID()}@example.test`,
      displayName: null,
    });
    chat = { userId, spaceId, botId, threadId };
    said = `said-${randomUUID()}`;
  });
  afterAll(async () => {
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  const clear = () =>
    runAsTenant(chat, () =>
      clearThread(db.prisma, {
        spaceId: chat.spaceId,
        threadId: chat.threadId,
        botId: chat.botId,
      }),
    );
  const say = (threadId = chat.threadId, role: "user" | "bot" = "user") =>
    createThreadMessage(prisma, { threadId, role, blocks: [{ kind: "text", text: said }] });

  async function startRun(
    data: Partial<Prisma.RunUncheckedCreateInput> = {},
    prompt = said,
  ): Promise<{ id: string; taskId: string }> {
    const scope = { ...chat, threadId: data.threadId ?? chat.threadId };
    const task = await prisma.task.create({ data: { ...scope, prompt, status: "completed" } });
    return prisma.run.create({
      data: { ...scope, taskId: task.id, status: "completed", trigger: "user", ...data },
      select: { id: true, taskId: true },
    });
  }
  const recordEffect = (
    runId: string,
    data: Partial<Prisma.ExternalEffectUncheckedCreateInput> = {},
  ) =>
    prisma.externalEffect.create({
      data: {
        spaceId: chat.spaceId,
        runId,
        kind: "shell",
        idempotencyKey: randomUUID(),
        status: "completed",
        request: { command: `echo ${said}` },
        result: { stdout: said },
        batchActions: [said],
        reviewDecision: "pass",
        reviewReason: `Prints ${said}`,
        ...data,
      },
    });
  const effect = (id: string) => prisma.externalEffect.findUniqueOrThrow({ where: { id } });
  const promptOf = async ({ taskId }: { taskId: string }) =>
    (await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).prompt;

  /** Every table with a row that still holds what was said, whatever the column. */
  async function tablesHoldingIt(): Promise<string[]> {
    const tables = await prisma.$queryRaw<{ name: string }[]>`
      SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`;
    const found: string[] = [];
    for (const { name } of tables) {
      const rows = await prisma.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM "${name}" x WHERE x::text LIKE $1 LIMIT 1`,
        `%${said}%`,
      );
      if (rows.length) found.push(name);
    }
    return found;
  }

  it("goes with the messages, and what happened stays", async () => {
    const asked = await say();
    const run = await startRun({ sourceMessageId: asked.id });
    const done = await recordEffect(run.id);
    const refused = await recordEffect(run.id, { status: "denied", result: { expired: true } });
    // A background helper works in a thread of its own; a side chat is deleted with its message.
    const helperThread = await prisma.thread.create({
      data: { spaceId: chat.spaceId, userId: chat.userId, helperBotId: chat.botId },
    });
    const helper = await startRun({
      threadId: helperThread.id,
      trigger: BACKGROUND_HELPER_TRIGGER,
      sourceMessageId: asked.id,
    });
    const helped = await recordEffect(helper.id);
    expect(await tablesHoldingIt()).toEqual(["external_effects", "messages", "tasks"]);

    await clear();

    expect(await tablesHoldingIt()).toEqual([]);
    for (const before of [done, refused, helped])
      expect(await effect(before.id)).toEqual({
        ...before,
        request: {},
        result: null,
        batchActions: null,
        reviewReason: null,
      });
    expect(await prisma.run.count({ where: { id: { in: [run.id, helper.id] } } })).toBe(2);
    // An agent CLI's session from before the clear is known by the older generation.
    const threads = { id: { in: [chat.threadId, helperThread.id] } };
    expect(
      await prisma.thread.findMany({
        where: threads,
        select: { historyCompactionGeneration: true },
      }),
    ).toEqual([{ historyCompactionGeneration: 1 }, { historyCompactionGeneration: 1 }]);
  });

  it("goes with other members' side chats and the helpers those started", async () => {
    const { spaceId, botId } = chat;
    const id = randomUUID();
    await prisma.user.create({ data: { id, name: "Another", email: `${id}@example.test` } });
    // Row security hides all of it from whoever clears the chat.
    const theirs = { spaceId, userId: id, memberUserId: id };
    const sideChat = async (threadId: string) => {
      const anchor = await createThreadMessage(prisma, { threadId, role: "bot", blocks: [] });
      return prisma.thread.create({ data: { ...theirs, sideChatOfMessageId: anchor.id } });
    };
    const startHelper = async (threadId: string, status: string) => {
      const card = await say(threadId, "bot");
      const own = await prisma.thread.create({ data: { ...theirs, helperBotId: botId } });
      await say(own.id, "bot");
      const from = { threadId: own.id, userId: id, sourceMessageId: card.id };
      const run = await startRun({ ...from, status, trigger: BACKGROUND_HELPER_TRIGGER });
      return { run, effect: await recordEffect(run.id), threadId: own.id };
    };
    const side = await sideChat(chat.threadId);
    const answering = await startRun({ threadId: side.id, userId: id, status: "running" });
    const done = await startHelper(side.id, "completed");
    const working = await startHelper(side.id, "running");
    // The same person's helper from another chat stays, and so does one without a run to tell.
    const other = await prisma.thread.create({ data: { ...theirs, memberBotId: botId } });
    const elsewhere = await startHelper((await sideChat(other.id)).id, "running");
    const unknown = await prisma.thread.create({ data: { ...theirs, helperBotId: botId } });
    const own = { spaceId, userId: chat.userId, memberUserId: chat.userId };
    const ownUnknown = await prisma.thread.create({ data: { ...own, helperBotId: botId } });
    for (const { id } of [unknown, ownUnknown]) await say(id, "bot");
    const count = (threadId: string) => prisma.message.count({ where: { threadId } });

    const cleared = await clear();

    expect(cleared.cancelledRunIds.sort()).toEqual([answering.id, working.run.id].sort());
    expect(await prisma.thread.findUnique({ where: { id: side.id } })).toBeNull();
    for (const { run, effect: before, threadId } of [done, working]) {
      expect(await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
        status: run.id === done.run.id ? "completed" : "cancelled",
      });
      expect(await effect(before.id)).toMatchObject({ request: {}, result: null });
      expect([await count(threadId), await promptOf(run)]).toEqual([0, ""]);
      expect(await prisma.thread.findUnique({ where: { id: threadId } })).toMatchObject({
        historyCompactionGeneration: 1,
      });
    }
    expect(await effect(elsewhere.effect.id)).toEqual(elsewhere.effect);
    expect([await count(elsewhere.threadId), await promptOf(elsewhere.run)]).toEqual([1, said]);
    expect([await count(unknown.id), await count(ownUnknown.id)]).toEqual([1, 0]);
  });

  it("leaves another chat of the same bot alone", async () => {
    const { spaceId, userId, botId } = chat;
    const other = await prisma.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    const elsewhere = await startRun({ threadId: other.id });
    const before = await recordEffect(elsewhere.id);

    await clear();

    expect(await effect(before.id)).toEqual(before);
    expect(await promptOf(elsewhere)).toBe(said);
  });

  it("closes a call that was still running, so its late result is not kept", async () => {
    const run = await startRun({ status: "running" });
    const running = await recordEffect(run.id, { status: "executing", result: undefined });
    // A tool that needs no approval runs as intended.
    const unasked = await recordEffect(run.id, { status: "intended", result: undefined });
    const approved = await recordEffect(run.id, { status: "approved", result: undefined });

    await clear();

    // The worker writes a result only over the status it left.
    for (const [id, status] of [
      [running.id, "executing"],
      [unasked.id, "intended"],
    ] as const)
      await prisma.externalEffect.updateMany({
        where: { id, status },
        data: { status: "completed", result: { stdout: said } },
      });
    expect(await tablesHoldingIt()).toEqual([]);
    expect(await effect(running.id)).toMatchObject({ status: "uncertain", result: null });
    // Never as approved: a tool of its kind would then run without asking.
    expect(await effect(unasked.id)).toMatchObject({ status: "denied", result: null });
    expect(await effect(approved.id)).toMatchObject({ status: "approved", request: {} });
  });

  it("keeps the app an approval on the owner's computer was for", async () => {
    const run = await startRun();
    const seen = await recordEffect(run.id, {
      kind: "user_computer_observe",
      request: { app: "Notes", reason: said },
    });

    await clear();

    expect((await effect(seen.id)).request).toEqual({ app: "Notes" });
    expect(await tablesHoldingIt()).toEqual([]);
  });

  it("keeps what a video still being made is checked and charged by", async () => {
    const run = await startRun();
    const job = { tool: "generate_video", executionId: "e1", threadGeneration: 0 };
    const charge = { organizationId: "org", micros: 5 };
    const made = await recordEffect(run.id, {
      kind: "media_generation_job",
      status: "media_pending",
      request: { ...job, charge, prompt: said },
      result: { provider: "fake", jobId: "j1" },
      batchActions: undefined,
      reviewReason: undefined,
    });

    await clear();

    expect(await effect(made.id)).toEqual({ ...made, request: { ...job, charge } });
  });

  it("does not wait for a video that is being posted", async () => {
    const run = await startRun();
    const made = await recordEffect(run.id, {
      kind: "media_generation_job",
      status: "media_polling",
      request: { prompt: said },
    });
    // Posting it holds the job's row, then asks for the thread's.
    await prisma.$transaction(async (tx) => {
      await tx.externalEffect.update({
        where: { id: made.id },
        data: { status: "media_completed" },
      });
      await clear();
      await tx.thread.update({
        where: { id: chat.threadId },
        data: { nextEventSeq: { increment: 0 } },
      });
    });
    expect((await effect(made.id)).status).toBe("media_completed");
  });

  it("leaves a run that starts while the chat is being cleared", async () => {
    const asked = await say();
    let clearing: Promise<unknown> | undefined;
    const [started, before] = await prisma.$transaction(
      async (tx) => {
        // Holds the clear after it cancelled the chat's runs, before it empties what they kept.
        await tx.$queryRaw`SELECT id FROM messages WHERE id = ${asked.id} FOR KEY SHARE`;
        clearing = clear();
        await expect
          .poll(async () => {
            const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
              SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND query LIKE '%FROM messages%FOR UPDATE%'`;
            return row?.waiting;
          })
          .toBe(1);
        const run = await startRun({ status: "queued", trigger: "routine" });
        // An earlier run of the same task has ended.
        await startRun({ taskId: run.taskId });
        return [run, await recordEffect(run.id, { status: "intended", result: undefined })];
      },
      { timeout: 15_000 },
    );
    await clearing;

    expect(await effect(before.id)).toEqual(before);
    expect(await promptOf(started)).toBe(said);
  });

  it("drops what the owner's phone or Mac apps were asked to save, and what they answered", async () => {
    const run = await startRun();
    const ask = (id: string, data: Partial<Prisma.NativeCalendarRequestUncheckedCreateInput>) =>
      prisma.nativeCalendarRequest.create({
        data: {
          id: `${id}-${randomUUID()}`,
          runId: run.id,
          spaceId: chat.spaceId,
          userId: chat.userId,
          sessionId: "session",
          deviceDigest: "mac",
          status: id,
          expiresAt: new Date(Date.now() + 60_000),
          ...data,
        },
      });
    await ask("pending", { operation: { action: "create_mail_draft", input: { body: said } } });
    await ask("claimed", { operation: { action: "create_mail_draft", input: { body: said } } });
    await ask("finished", { result: { status: "ok", data: { subject: said } } });

    await clear();

    expect(await tablesHoldingIt()).toEqual([]);
    // Not even an empty one, which the device could still answer.
    expect(await prisma.nativeCalendarRequest.count({ where: { runId: run.id } })).toBe(0);
  });

  it("drops what each member's phone was asked and answered", async () => {
    const id = randomUUID();
    await prisma.user.create({ data: { id, name: "Another", email: `${id}@example.test` } });
    const invoke = async (
      phase: string,
      userId = chat.userId,
      input: Prisma.InputJsonObject = { app: said },
    ) => {
      const phone = await prisma.userDevice.create({
        data: {
          userId,
          name: "Phone",
          platform: "android",
          kind: "mobile",
          tokenHash: randomUUID(),
        },
      });
      const call = await recordEffect((await startRun({ userId })).id, { kind: "phone_app_usage" });
      return prisma.deviceInvocation.create({
        data: {
          effectId: call.id,
          deviceId: phone.id,
          userId,
          spaceId: chat.spaceId,
          runId: call.runId,
          action: "app_usage.today",
          actionVersion: 1,
          input,
          result: phase === "succeeded" ? { apps: [said] } : undefined,
          deadline: new Date(Date.now() + 60_000),
          phase,
        },
      });
    };
    const answered = await invoke("succeeded");
    // Row security hides this one from whoever clears the chat.
    const theirs = await invoke("succeeded", id);
    const waiting = await invoke("queued");
    const working = await invoke("claimed", chat.userId, {});

    await clear();

    const invocation = (id: string) => prisma.deviceInvocation.findUniqueOrThrow({ where: { id } });
    for (const before of [answered, theirs])
      expect(await invocation(before.id)).toEqual({ ...before, input: {}, result: null });
    // The phone has not read it, and now never does.
    expect(await invocation(waiting.id)).toEqual({ ...waiting, input: {}, phase: "expired" });
    // The phone may have done it, but its answer comes too late to be kept.
    expect(await invocation(working.id)).toEqual({ ...working, phase: "uncertain" });
  });

  it("empties an encrypted prompt, which then reads as empty", async () => {
    const sealed = createDb(databaseUrl!, { encryptContent: true });
    const reader = asSystem(sealed.prisma);
    const plaintext = async () =>
      (await contentEncryptionStatus(prisma)).tables.find((t) => t.table === "tasks")!.plaintext;
    try {
      const before = await plaintext();
      const task = await reader.task.create({
        data: { ...chat, prompt: said, status: "completed" },
      });
      await reader.run.create({
        data: { ...chat, taskId: task.id, status: "completed", trigger: "user" },
      });

      await clear();

      expect((await reader.task.findUniqueOrThrow({ where: { id: task.id } })).prompt).toBe("");
      // Nothing is left to encrypt.
      expect(await plaintext()).toBe(before);
    } finally {
      await sealed.prisma.$disconnect();
      await sealed.pool.end();
    }
  });
});
