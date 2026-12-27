import { randomUUID } from "node:crypto";
import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  clearThread,
  createDb,
  createThreadMessage,
  loadRunHistoryMessages,
  provisionMessagingIdentity,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileStrategicInitiatives } from "../routines/strategic-initiative.js";
import { storeProductPhoto } from "../storage/thread-artifacts.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("kept listing photos and the daily check-in's chat (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let chat: { userId: string; spaceId: string; botId: string; threadId: string };
  const identity = () =>
    provisionMessagingIdentity(prisma, {
      provider: "email",
      address: `photos-${randomUUID()}@example.test`,
      displayName: null,
    });

  beforeAll(() => {
    db = createDb(databaseUrl!, { encryptContent: false });
    prisma = asSystem(db.prisma);
  });
  beforeEach(async () => {
    const { userId, spaceId, botId, threadId } = await identity();
    chat = { userId, spaceId, botId, threadId };
  });
  afterAll(async () => {
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  async function startRun(status: "running" | "completed", createdAt = new Date()) {
    const task = await prisma.task.create({ data: { ...chat, prompt: "find one", status } });
    const data = { ...chat, taskId: task.id, status, trigger: "user" as const, createdAt };
    return prisma.run.create({ data, select: { id: true } });
  }
  const clear = () => runAsTenant(chat, () => clearThread(db.prisma, chat));
  function keepPhoto(runId: string, put = async () => ({ id: randomUUID() })) {
    const artifacts = { put, remove: vi.fn(async () => undefined) };
    const kept = runAsTenant(chat, () =>
      storeProductPhoto(
        { prisma: db.prisma, artifacts: artifacts as unknown as ArtifactStore },
        { ...chat, runId, operationId: "photo", bytes: new Uint8Array([1]) },
      ),
    );
    return { kept, remove: artifacts.remove };
  }
  const photos = () => prisma.artifact.count({ where: { spaceId: chat.spaceId } });

  it("clears a photo kept before its card was posted, and keeps none after", async () => {
    const run = await startRun("running");
    await keepPhoto(run.id).kept;
    expect(await photos()).toBe(1);
    expect((await clear()).removedStorageKeys).toHaveLength(1);
    expect(await photos()).toBe(0);

    // The chat is cleared while the photo's bytes are being written.
    const late = await startRun("running");
    const { kept, remove } = keepPhoto(late.id, async () => {
      await clear();
      return { id: randomUUID() };
    });
    await expect(kept).rejects.toThrow("the run has ended");
    expect(remove).toHaveBeenCalledOnce();
    expect(await photos()).toBe(0);
  });

  it("reads only the owner's own words for a daily check-in", async () => {
    const other = await identity();
    const say = (text: string, authorUserId: string, blocks: MessageBlock[] = []) =>
      createThreadMessage(prisma, {
        threadId: chat.threadId,
        role: "user",
        authorUserId,
        blocks: [...blocks, { kind: "text", text }],
      });
    await say("mine", chat.userId);
    await say("theirs", other.userId);
    const read = await runAsTenant(chat, () =>
      loadRunHistoryMessages(db.prisma, { id: "check-in", ...chat }, 10, undefined, {
        ownerMessages: 10,
      }),
    );
    expect(read.map((message) => message.blocks)).toEqual([[{ kind: "text", text: "mine" }]]);
  });

  it("queues a check-in only once the chat has been quiet for two hours", async () => {
    const now = new Date("2026-11-02T12:00:00.000Z");
    const queued = async () => {
      await reconcileStrategicInitiatives({
        prisma,
        jobs: { publish: async () => undefined } as never,
        now,
        pageSize: 50,
      });
      return prisma.run.count({ where: { botId: chat.botId, trigger: "routine" } });
    };
    await prisma.bot.update({ where: { id: chat.botId }, data: { conversationMode: "shared" } });
    await startRun("completed", new Date("2026-11-02T08:00:00.000Z"));
    const recent = await startRun("completed", new Date("2026-11-02T11:50:00.000Z"));
    expect(await queued()).toBe(0);
    await prisma.run.delete({ where: { id: recent.id } });
    expect(await queued()).toBe(1);
  });
});
