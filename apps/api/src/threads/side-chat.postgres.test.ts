import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { LocalArtifactStore, readPublicTask } from "@rakazo/adapters";
import type { MessageBlock } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, ClientError } from "@rakazo/core";
import { createSealedBoxKey } from "@rakazo/core/node/sealed-box";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  clearThread,
  createDb,
  createThreadMessage,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountArtifactHttpRoutes } from "../content/artifact-routes.js";
import { createOwnedArtifact } from "../content/artifacts.js";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { listPendingApprovals } from "./pending-approvals.js";
import { sendThreadMessage } from "./thread-dispatch.js";
import { reactToThreadMessage } from "./thread-reactions.js";
import { resolveThreadTarget } from "./thread-target.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

const DOT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe.skipIf(!enabled)("side questions (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let identity: Awaited<ReturnType<typeof provisionMessagingIdentity>>;

  beforeAll(() => {
    const db = createDb(databaseUrl!, { encryptContent: true });
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });

  afterAll(async () => {
    await close?.();
  });

  beforeEach(async () => {
    identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address: `btw-${randomUUID()}` }),
    );
  });

  afterEach(async () => {
    const { spaceId, userId } = identity;
    await system.messagingIdentity.deleteMany({ where: { userId } });
    await system.organization.deleteMany({ where: { id: spaceId } });
    await system.user.deleteMany({ where: { id: userId } });
  });

  const signIn = (artifacts?: LocalArtifactStore) => {
    const { userId, spaceId } = identity;
    const actor = { userId, spaceId, email: "btw@example.test", isDeploymentOwner: false };
    const deps = {
      prisma,
      artifacts,
      env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
      events: { notify: async () => {} },
    } as unknown as RouterDeps;
    const client = createRouterClient(createRouter(deps), { context: { actor } });
    const app = new Hono();
    mountArtifactHttpRoutes(app, deps, async () => actor, deps.env as never);
    return { actor, app, threads: client.threads, artifacts: client.artifacts };
  };

  it("isolates side messages and deletes them with their anchor", async () => {
    const { spaceId, userId, botId, threadId } = identity;
    await system.message.createMany({
      data: [
        { threadId, seq: 0, role: "user", blocks: [{ kind: "text", text: "Draft the SLA memo" }] },
        {
          threadId,
          seq: 1,
          role: "bot",
          botId,
          blocks: [{ kind: "text", text: "Here is the SLA memo draft." }],
        },
      ],
    });
    await system.message.create({
      data: {
        threadId,
        seq: 2,
        role: "user",
        blocks: [{ kind: "text", text: "This arrived after the side chat started." }],
      },
    });
    const before = await system.message.findMany({ where: { threadId }, orderBy: { seq: "asc" } });
    const eventsBefore = await system.event.count({ where: { threadId } });

    const { actor, threads } = signIn();
    const start = { botId, messageId: before[1]!.id, clientNonce: randomUUID() };
    const side = await threads.startSideChat(start);
    expect(await threads.startSideChat(start)).toEqual(side);
    const target = { botId, sideThreadId: side.id };
    const resolved = await runAsTenant(actor, () => resolveThreadTarget(prisma, actor, target));
    expect(resolved.threadId).toBe(side.id);
    await expect(
      resolveThreadTarget(system, { ...actor, userId: "another" }, target),
    ).rejects.toBeInstanceOf(IsolationError);
    await expect(
      resolveThreadTarget(system, actor, { botId, sideThreadId: threadId }),
    ).rejects.toBeInstanceOf(IsolationError);
    const file = await runAsTenant(actor, () =>
      createOwnedArtifact(
        { prisma, artifacts: { put: async () => ({ id: randomUUID() }) } as never },
        actor,
        {
          botId,
          expectedThreadId: side.id,
          name: "notes.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("notes").toString("base64"),
        },
      ),
    );
    expect(await system.artifact.findUnique({ where: { id: file.id } })).toMatchObject({
      memberUserId: userId,
    });
    const jobs = { enqueue: async () => {}, enqueueIn: async () => {} } as never;
    await runAsTenant(actor, () =>
      sendThreadMessage(
        { prisma, jobs, sandbox: {} as never, events: { notify: async () => {} } as never },
        actor,
        resolved,
        { text: "What is an SLA?", artifactIds: [file.id], clientNonce: randomUUID() },
      ),
    );
    const reply = await runAsTenant(actor, () =>
      createThreadMessage(prisma, {
        threadId: side.id,
        role: "bot",
        botId,
        blocks: [{ kind: "text", text: "A service level agreement." }],
      }),
    );
    await runAsTenant(actor, () =>
      reactToThreadMessage({ prisma, jobs }, actor, resolved, {
        messageId: reply.id,
        reaction: "👍",
        clientNonce: randomUUID(),
        mayStartTurn: false,
      }),
    );
    expect(await threads.sideChats({ botId })).toEqual([
      { id: side.id, messageId: before[1]!.id, question: "What is an SLA?" },
    ]);
    expect((await threads.get(target)).messages).toHaveLength(3);
    expect(await system.run.count({ where: { threadId: side.id } })).toBe(1);
    await expect(
      system.message.findMany({ where: { threadId }, orderBy: { seq: "asc" } }),
    ).resolves.toEqual(before);
    expect(await system.event.count({ where: { threadId } })).toBe(eventsBefore);
    const cleared = await runAsTenant(actor, () =>
      clearThread(prisma, { threadId, botId, spaceId }),
    );
    expect(cleared.cancelledRunIds).toHaveLength(1);
    expect(await system.thread.findUnique({ where: { id: side.id } })).toBeNull();
    expect(await system.message.count({ where: { threadId: side.id } })).toBe(0);
  });

  it("keeps files out of a temporary chat and hides it once it ends", async () => {
    const { spaceId, userId, botId, threadId } = identity;
    const actor = { userId, spaceId, email: "btw@example.test", isDeploymentOwner: false };
    const anchor = await system.message.create({
      data: { threadId, seq: 0, role: "bot", botId, blocks: [{ kind: "text", text: "Hello" }] },
    });
    const router = createRouter({
      prisma,
      env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
    } as unknown as RouterDeps);
    const { threads } = createRouterClient(router, { context: { actor } });
    const { id } = await threads.startSideChat({ botId, messageId: anchor.id });
    const target = { botId, sideThreadId: id };
    const mark = (data: { temporaryUntil?: Date; temporaryClosedAt?: Date }) =>
      system.thread.update({ where: { id }, data });
    const inAnHour = new Date(Date.now() + 3_600_000);
    await mark({ temporaryUntil: inAnHour });

    const file = await runAsTenant(actor, () =>
      createOwnedArtifact(
        { prisma, artifacts: { put: async () => ({ id: randomUUID() }) } as never },
        actor,
        {
          botId,
          name: "notes.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("notes").toString("base64"),
        },
      ),
    );
    const resolve = () => runAsTenant(actor, () => resolveThreadTarget(prisma, actor, target));
    const resolved = await resolve();
    const jobs = { enqueue: async () => {}, enqueueIn: async () => {} } as never;
    const send = (artifactIds?: string[]) =>
      runAsTenant(actor, () =>
        sendThreadMessage(
          { prisma, jobs, sandbox: {} as never, events: { notify: async () => {} } as never },
          actor,
          resolved,
          { text: "What is an SLA?", artifactIds, clientNonce: randomUUID() },
        ),
      );
    await expect(send([file.id])).rejects.toBeInstanceOf(ClientError);
    await send();
    expect(await system.message.count({ where: { threadId: id } })).toBe(1);
    expect(await threads.sideChats({ botId })).toHaveLength(1);
    // 답을 기다리는 승인 카드와, 작업 번호로 읽는 답도 대화와 함께 사라진다.
    const run = await system.run.findFirstOrThrow({ where: { threadId: id } });
    await system.run.update({ where: { id: run.id }, data: { status: "waiting_input" } });
    const effect = { spaceId, runId: run.id, kind: "open_url", request: {} };
    await system.externalEffect.create({
      data: { ...effect, idempotencyKey: randomUUID(), status: "intended" },
    });
    const actions = ["allow", "deny"].map((id) => ({ id, label: id }));
    const card = { kind: "ask", text: "Allow?", approvalEffectId: "effect", actions };
    await system.message.create({
      data: { threadId: id, seq: 1, role: "bot", botId, runId: run.id, blocks: [card] },
    });
    const cards = { prisma, env: { approvalCardKey: "test" } } as never;
    const shown = () =>
      runAsTenant(actor, async () => [
        (await listPendingApprovals(cards, actor)).waiting.cards.length,
        Boolean(await readPublicTask(prisma, { taskId: run.taskId, userId, spaceId })),
      ]);
    expect(await shown()).toEqual([1, true]);

    for (const ended of [
      { temporaryUntil: new Date() },
      { temporaryUntil: inAnHour, temporaryClosedAt: new Date() },
    ]) {
      await mark(ended);
      await expect(resolve()).rejects.toBeInstanceOf(IsolationError);
      expect(await threads.sideChats({ botId })).toEqual([]);
      expect(await shown()).toEqual([0, false]);
    }
  });

  it("takes files in the person's own side chat only, and none in a temporary chat", async () => {
    const { userId, spaceId, botId, threadId } = identity;
    const root = await mkdtemp(path.join(tmpdir(), "side-chat-files-"));
    try {
      const anchor = await system.message.create({
        data: { threadId, seq: 0, role: "bot", botId, blocks: [{ kind: "text", text: "Draft." }] },
      });
      const { app, threads, artifacts } = signIn(new LocalArtifactStore(root));
      const open = async () =>
        (await threads.startSideChat({ botId, messageId: anchor.id, clientNonce: randomUUID() }))
          .id;
      const create = async (expectedThreadId: string) => {
        const { id } = await artifacts.create({
          botId,
          expectedThreadId,
          name: "dot.png",
          mimeType: "image/png",
          contentBase64: DOT_PNG,
        });
        return id;
      };
      const stream = async (expectedThreadId: string) => {
        const query = new URLSearchParams({ botId, expectedThreadId, mimeType: "text/plain" });
        const response = await app.request(`/api/artifacts?${query}`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", "x-rakazo-file-name": "a.txt" },
          body: "notes",
        });
        const { id } = (await response.json()) as { id?: string };
        return id ?? response.status;
      };
      const side = await open();
      const picture = await create(side);
      const markUp = async (expectedThreadId: string) => {
        const { id } = await artifacts.markUp({
          botId,
          expectedThreadId,
          artifactId: picture,
          marks: [{ kind: "pin", at: [0.5, 0.5] }],
          clientNonce: randomUUID(),
        });
        return id;
      };
      const made = [picture, await stream(side), await markUp(side)] as string[];
      const rows = await system.artifact.findMany({ where: { id: { in: made } } });
      expect(rows.map(({ memberUserId }) => memberUserId)).toEqual([userId, userId, userId]);

      const temporary = await open();
      await system.thread.update({
        where: { id: temporary },
        data: { temporaryUntil: new Date(Date.now() + 60_000) },
      });
      const others = await open();
      const otherId = randomUUID();
      await system.user.create({
        data: { id: otherId, name: "Other", email: `${otherId}@example.test` },
      });
      await system.thread.update({ where: { id: others }, data: { memberUserId: otherId } });
      const moved = { code: "CHAT_MOVED" };
      for (const chat of [temporary, others]) {
        await expect(create(chat)).rejects.toMatchObject(moved);
        await expect(markUp(chat)).rejects.toMatchObject(moved);
        expect(await stream(chat)).toBe(409);
      }
      // With private chats, a file for the temporary chat would pass for the person's own.
      await system.bot.update({ where: { id: botId }, data: { conversationMode: "private" } });
      expect(await stream(temporary)).toBe(409);
      await expect(create(temporary)).rejects.toMatchObject(moved);
      await system.user.delete({ where: { id: otherId } });
      expect(await system.artifact.count({ where: { spaceId } })).toBe(made.length);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("answers a question and stops a helper from the side chat their cards are in", async () => {
    const { spaceId, userId, botId, threadId } = identity;
    const anchor = await system.message.create({
      data: { threadId, seq: 0, role: "bot", botId, blocks: [{ kind: "text", text: "Draft." }] },
    });
    const { threads } = signIn();
    const side = await threads.startSideChat({
      botId,
      messageId: anchor.id,
      clientNonce: randomUUID(),
    });
    const owned = { spaceId, botId, threadId: side.id, userId, status: "running" as const };
    const task = await system.task.create({ data: { ...owned, prompt: "Send it" } });
    const run = await system.run.create({
      data: { ...owned, taskId: task.id, trigger: "user", startedAt: new Date() },
    });
    const question: MessageBlock = {
      kind: "tool_question",
      question: { source: "Mail", message: "Send it?", fields: [] },
      status: "pending",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      publicKey: createSealedBoxKey().publicKey,
    };
    const card = await system.message.create({
      data: {
        threadId: side.id,
        botId,
        runId: run.id,
        seq: 0,
        role: "bot",
        blocks: [question],
      },
    });
    const answer = { botId, messageId: card.id, action: "decline" as const };
    // The bot's own chat holds no such card.
    await expect(threads.answerToolQuestion(answer)).rejects.toMatchObject({ code: "CONFLICT" });
    await threads.answerToolQuestion({ ...answer, sideThreadId: side.id });
    expect((await threads.get({ botId, sideThreadId: side.id })).messages[0]?.blocks).toMatchObject(
      [{ kind: "tool_question", status: "declined" }],
    );

    // So does Stop on a helper it started.
    const helper = await system.run.create({
      data: {
        ...owned,
        threadId: (await system.thread.create({ data: { spaceId, userId, helperBotId: botId } }))
          .id,
        taskId: task.id,
        trigger: BACKGROUND_HELPER_TRIGGER,
        sourceMessageId: card.id,
      },
    });
    const status = async () =>
      (await system.run.findUniqueOrThrow({ where: { id: helper.id } })).status;
    await threads.stopHelper({ botId, messageId: card.id });
    expect(await status()).toBe("running");
    await threads.stopHelper({ botId, sideThreadId: side.id, messageId: card.id });
    expect(await status()).toBe("cancelled");
  });
});
