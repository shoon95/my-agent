import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import {
  ClientError,
  TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR,
  TEMPORARY_CHAT_CLI_MODEL_ERROR,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  accountPreferencesChangesScope,
  asSystem,
  clearThread,
  createDb,
  createThreadMessage,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { getLogContext, OMIT_CONTENT, runWithLogContext } from "@rakazo/logging";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { createOwnedArtifact } from "../content/artifacts.js";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { listTemporaryChats } from "./side-chats.js";
import { sendThreadMessage } from "./thread-dispatch.js";
import { reactToThreadMessage } from "./thread-reactions.js";
import { resolveThreadTarget } from "./thread-target.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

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

    const actor = { userId, spaceId, email: "btw@example.test", isDeploymentOwner: false };
    const router = createRouter({
      prisma,
      env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
    } as unknown as RouterDeps);
    const { threads } = createRouterClient(router, { context: { actor } });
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
    const list = () => threads.sideChats({ botId, temporary: true });
    expect(await list()).toHaveLength(1);

    for (const ended of [
      { temporaryUntil: new Date() },
      { temporaryUntil: inAnHour, temporaryClosedAt: new Date() },
    ]) {
      await mark(ended);
      await expect(resolve()).rejects.toBeInstanceOf(IsolationError);
      expect(await list()).toEqual([]);
    }
  });

  it("starts only at a message of the bot's own chat that the person can read", async () => {
    const { spaceId, userId, botId, threadId } = identity;
    const actor = { userId, spaceId, email: "btw@example.test", isDeploymentOwner: false };
    const data = { threadId, role: "bot", botId };
    const shown = await system.message.create({ data: { ...data, seq: 0, blocks: [] } });
    // 다른 사람에게 온 연결 카드는 같은 대화에 있어도 이 사람에게 보이지 않는다.
    const card = { kind: "app_connect", requestedByUserId: "another-member" };
    const hidden = await system.message.create({ data: { ...data, seq: 1, blocks: [card] } });
    const router = createRouter({
      prisma,
      env: { webOrigin: "http://localhost:5173", defaultProvider: "fake", defaultModel: "fake" },
      events: {},
      temporaryChatRefusal: async () => undefined,
    } as unknown as RouterDeps);
    const { threads } = createRouterClient(router, { context: { actor } });
    const side = await threads.startSideChat({ botId, messageId: shown.id });
    const nested = await system.message.create({
      data: { ...data, threadId: side.id, seq: 0, blocks: [] },
    });
    for (const { id: messageId } of [hidden, nested])
      for (const open of [threads.startSideChat, threads.openTemporaryChat])
        await expect(open({ botId, messageId })).rejects.toBeInstanceOf(IsolationError);
    expect(await system.thread.count({ where: { spaceId } })).toBe(2);
  });

  it("lists only a member's own open temporary chats in this Space, without their words", async () => {
    const { spaceId, userId } = identity;
    const guest = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address: `btw-${randomUUID()}` }),
    );
    onTestFinished(async () => {
      await system.messagingIdentity.deleteMany({ where: { userId: guest.userId } });
      await system.organization.deleteMany({ where: { id: guest.spaceId } });
      await system.user.deleteMany({ where: { id: guest.userId } });
    });
    // 트리거가 공간의 구성원으로도 넣는다.
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: spaceId,
        userId: guest.userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    const chatWith = async (name: string, bot: { access?: string; conversationMode?: string }) => {
      const { id } = await system.bot.create({
        data: { spaceId, userId, name, color: "blue", ...bot },
      });
      const { id: threadId } = await system.thread.create({
        data: bot.conversationMode
          ? { spaceId, userId: guest.userId, memberUserId: guest.userId, memberBotId: id }
          : { spaceId, userId, botId: id },
      });
      return { threadId, botId: id };
    };
    const hours = (count: number) => new Date(Date.now() + count * 3_600_000);
    const open = async (
      { threadId, botId }: { threadId: string; botId: string },
      temporaryUntil: Date | null,
      more: { spaceId?: string; memberUserId?: string; temporaryClosedAt?: Date } = {},
    ) => {
      const blocks = [{ kind: "text", text: "Yellow giraffe." }];
      const seq = await system.message.count({ where: { threadId } });
      const anchor = await system.message.create({ data: { threadId, seq, role: "bot", blocks } });
      const member = more.memberUserId ?? guest.userId;
      const { id } = await system.thread.create({
        data: {
          spaceId,
          userId: member,
          memberUserId: member,
          sideChatOfMessageId: anchor.id,
          temporaryUntil,
          ...more,
        },
      });
      const data = { threadId: id, seq: 0, role: "user", blocks };
      await system.message.create({ data });
      return { id, botId, messageId: anchor.id, temporaryUntil: temporaryUntil?.toISOString() };
    };
    const shared = await chatWith("Shared bot", {});
    const selected = async (name: string, memberUserId: string) => {
      const chat = await chatWith(name, { access: "selected" });
      await system.botMember.create({
        data: { spaceId, botId: chat.botId, userId: memberUserId },
      });
      return chat;
    };
    const own = await open(
      await chatWith("Private bot", { conversationMode: "private" }),
      hours(1),
    );
    const plain = await open(shared, hours(2));
    const hidden = await open(await selected("Hidden bot", userId), hours(3));
    const member = await open(await selected("Member bot", guest.userId), hours(4));
    const switched = await open(await chatWith("Switched bot", {}), hours(5));
    await system.bot.update({
      where: { id: switched.botId },
      data: { conversationMode: "private" },
    });
    await open(shared, null);
    await open(shared, hours(-1));
    await open(shared, hours(1), { temporaryClosedAt: new Date() });
    await open(shared, hours(1), { memberUserId: userId });
    await open(guest, hours(1), { spaceId: guest.spaceId });

    const actor = {
      userId: guest.userId,
      spaceId,
      email: "btw@example.test",
      isDeploymentOwner: false,
    };
    const { threads } = createRouterClient(
      createRouter({
        prisma,
        env: { webOrigin: "http://localhost:5173" },
      } as unknown as RouterDeps),
      { context: { actor } },
    );
    // 행 단위 보안이 먼저 막지 않게 system으로도 불러, 함수 자신이 주인과 공간을 확인하는지 본다.
    const closed = { botId: null, messageId: null };
    const listed = (hiddenBot: object) => [
      { ...own, botName: "Private bot" },
      { ...plain, botName: "Shared bot" },
      { ...hidden, ...hiddenBot },
      { ...member, botName: "Member bot" },
      { ...switched, ...closed, botName: "Switched bot" },
    ];
    for (const list of [threads.temporaryChats, () => listTemporaryChats(system, actor)])
      expect(await list()).toEqual(listed({ ...closed, botName: "" }));
    // 봇 id를 주는 대화만 실제로 열린다.
    const reach = ({ id, botId }: { id: string; botId: string }) =>
      resolveThreadTarget(system, actor, { botId, sideThreadId: id });
    for (const chat of [own, plain, member])
      expect(await reach(chat)).toMatchObject({ threadId: chat.id });
    for (const chat of [hidden, switched])
      await expect(reach(chat)).rejects.toBeInstanceOf(IsolationError);
    await system.spaceMember.update({
      where: { spaceId_userId: { spaceId, userId: guest.userId } },
      data: { role: "owner" },
    });
    expect(await threads.temporaryChats()).toEqual(listed({ botName: "Hidden bot" }));
  });

  it("opens and ends a temporary chat whose words never leave it", async () => {
    const { spaceId, userId, botId, threadId } = identity;
    const actor = { userId, spaceId, email: "btw@example.test", isDeploymentOwner: false };
    const { id: messageId } = await system.message.create({
      data: { threadId, seq: 0, role: "bot", botId, blocks: [{ kind: "text", text: "Hello" }] },
    });
    const changes: string[][] = [];
    let refusal: string | undefined;
    const router = createRouter({
      prisma,
      env: { webOrigin: "http://localhost:5173", agentRuntime: "scripted" },
      events: {
        publishSpaceChange: async (...change: string[]) => changes.push(change),
        publishRosterChange: async ({ userIds }: { userIds: string[] }) =>
          changes.push([...userIds, "roster"]),
      },
      temporaryChatRefusal: async () => refusal,
    } as unknown as RouterDeps);
    const { bots, threads, voice } = createRouterClient(router, { context: { actor } });

    expect(await threads.temporaryChatSupport({ botId })).toEqual({ refusal: null });
    const { id, temporaryUntil } = await threads.openTemporaryChat({ botId, messageId });
    expect(await system.thread.findUniqueOrThrow({ where: { id } })).toMatchObject({
      memberUserId: userId,
      sideChatOfMessageId: messageId,
      temporaryUntil: new Date(temporaryUntil),
    });
    const say = (role: "user" | "bot") =>
      runAsTenant(actor, () =>
        createThreadMessage(prisma, {
          threadId: id,
          role,
          botId,
          blocks: [{ kind: "text", text: "Yellow giraffe." }],
        }),
      );
    await say("user");
    const reply = await say("bot");
    const target = { botId, sideThreadId: id };
    // 폰은 대화를 읽은 답으로 임시 대화인지 안다.
    expect((await threads.get(target)).temporaryUntil).toBe(temporaryUntil);
    expect((await threads.get({ botId })).temporaryUntil).toBeNull();
    // 이 칸을 모르는 앱은 임시 대화를 보통 곁가지로 보여 줄 것이다.
    expect(await threads.sideChats({ botId })).toEqual([]);
    expect(await threads.sideChats({ botId, temporary: true })).toEqual([
      { id, messageId, question: "", temporaryUntil },
    ]);
    const kept = { code: "TEMPORARY_CHAT" };
    await expect(threads.createReplyPage({ ...target, messageId: reply.id })).rejects.toMatchObject(
      kept,
    );
    await expect(
      voice.prepare({ text: "Yellow giraffe.", botId, threadId: id }),
    ).rejects.toMatchObject(kept);
    expect(await system.page.count({ where: { spaceId } })).toBe(0);
    // 끝난 대화처럼 "없는 대화"로 답하면 앱이 까닭을 알려 줄 수 없다.
    await expect(
      threads.send({ ...target, text: "File", artifactIds: ["file-1"] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Temporary chats don't take files." });
    const omitsContent = (chat: { botId: string; sideThreadId?: string }) =>
      runWithLogContext({}, async () => {
        await runAsTenant(actor, () => resolveThreadTarget(prisma, actor, chat));
        return getLogContext()[OMIT_CONTENT];
      });
    expect(await omitsContent(target)).toBe(true);
    expect(await omitsContent({ botId })).toBeUndefined();

    for (const [message, code] of [
      [TEMPORARY_CHAT_CLI_MODEL_ERROR, "TEMPORARY_CHAT_MODEL"],
      [TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR, "TEMPORARY_CHAT_SETUP_TOKEN"],
    ]) {
      refusal = message;
      expect(await threads.temporaryChatSupport({ botId })).toEqual({ refusal: code });
      await expect(threads.openTemporaryChat({ botId, messageId })).rejects.toMatchObject({
        code,
        message,
      });
    }
    expect(await system.thread.count({ where: { spaceId, sideChatOfMessageId: messageId } })).toBe(
      1,
    );

    await expect(threads.closeTemporaryChat({ sideThreadId: threadId })).rejects.toBeInstanceOf(
      IsolationError,
    );
    // 임시 대화를 여닫은 것은 같은 공간의 다른 사람에게 알리지 않는다.
    const mine = [
      [accountPreferencesChangesScope(userId), "sideChats"],
      [userId, "roster"],
    ];
    expect(changes).toEqual(mine);
    // 답을 기다리던 대화를 끝내면 봇의 상태가 바뀌므로, 다른 화면도 목록을 다시 읽어야 한다.
    const task = await system.task.create({
      data: { spaceId, botId, threadId: id, userId, prompt: "", status: "running" },
    });
    await system.run.create({
      data: {
        spaceId,
        botId,
        threadId: id,
        taskId: task.id,
        userId,
        status: "waiting_input",
        trigger: "user",
      },
    });
    const status = async () => (await bots.list()).find((bot) => bot.id === botId)?.status;
    expect(await status()).toBe("waiting_input");
    await threads.closeTemporaryChat({ sideThreadId: id });
    expect(await status()).toBe("idle");
    expect(changes.slice(2).sort()).toEqual([...mine, [spaceId, "runs"]].sort());
    for (const late of [
      () => threads.closeTemporaryChat({ sideThreadId: id }),
      () => threads.send({ ...target, text: "Late" }),
    ])
      await expect(late()).rejects.toBeInstanceOf(IsolationError);
    // 말을 적기 직전에 다른 기기에서 끝낸 때도 같다.
    refusal = undefined;
    const other = await threads.openTemporaryChat({ botId, messageId });
    let sent: Promise<unknown> = Promise.resolve();
    await system.$transaction(async (tx) => {
      await tx.thread.delete({ where: { id: other.id } });
      sent = threads.send({ botId, sideThreadId: other.id, text: "Late" }).catch((error) => error);
      await vi.waitFor(
        async () => {
          const waiting = await system.$queryRaw<unknown[]>`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          expect(waiting).toHaveLength(1);
        },
        { timeout: 4_000 },
      );
    });
    expect(await sent).toBeInstanceOf(IsolationError);
    const left = { where: { spaceId }, select: { id: true } };
    expect(await system.thread.findMany(left)).toEqual([{ id: threadId }]);
  });
});
