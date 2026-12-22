import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type { Actor, PendingApproval, PendingApprovalList } from "@rakazo/contracts";
import { CARD_NOT_WAITING_ERROR } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createGroupRepos,
  createRepos,
  createSpaceForMember,
  createThreadEvents,
  createThreadMessage,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const DAY = 24 * 60 * 60 * 1000;
const actions = ["allow", "deny"].map((id) => ({ id, label: id }));

describe.skipIf(!enabled)("runs.approvals (PostgreSQL)", () => {
  const { prisma, pool } = createDb(process.env.DATABASE_URL!);
  const system = asSystem(prisma);
  const router = createRouter({
    prisma,
    events: createThreadEvents(prisma),
    jobs: { enqueue: vi.fn(), cancel: vi.fn(), close: async () => undefined },
    secrets: { load: vi.fn() },
    sandbox: {},
    env: { agentRuntime: "scripted", deploymentModelConfigured: false },
  } as unknown as RouterDeps);
  const as = (actor: Actor) => createRouterClient(router, { context: { actor } });
  let me: Actor;
  let other: Actor;
  let botId: string;
  let threadId: string;

  const identity = async () => {
    const address = `approvals-${randomUUID()}`;
    const { botId, spaceId, userId } = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address }),
    );
    return { botId, actor: { spaceId, userId } as Actor };
  };
  const newBot = async (actor: Actor, name: string) => {
    const input = { name, description: "", instructions: "", notifyOnFinish: false };
    const bot = await runAsTenant(actor, () => createRepos(prisma).createBot(actor, input));
    return { botId: bot.id, threadId: await mainThread(bot.id) };
  };
  const mainThread = async (id: string) =>
    (await system.thread.findUniqueOrThrow({ where: { botId: id } })).id;
  const titles = ({ cards }: PendingApprovalList) =>
    cards.map(({ message: { blocks } }) => blocks[0]?.kind === "ask" && blocks[0].text);

  /** A run that asked, with its card in `cardThreadId` or the run's own chat. */
  const ask = async (
    text: string,
    run: Partial<Prisma.RunUncheckedCreateInput> = {},
    { cardThreadId, expiredAgo }: { cardThreadId?: string; expiredAgo?: number } = {},
  ) => {
    const expired = expiredAgo !== undefined;
    const at = Date.now() - (expiredAgo ?? 0);
    const { spaceId = me.spaceId, userId = me.userId } = run;
    const owner = {
      spaceId,
      userId,
      botId: run.botId ?? botId,
      threadId: run.threadId ?? threadId,
    };
    const task = await system.task.create({ data: { ...owner, prompt: text, status: "queued" } });
    const { id: runId } = await system.run.create({
      data: {
        trigger: expired ? "routine" : "user",
        status: expired ? "completed" : "waiting_input",
        ...run,
        ...owner,
        taskId: task.id,
      },
    });
    const request = (settled = {}) => {
      const call = { spaceId, runId, kind: "shell", request: {}, status: "intended", ...settled };
      return system.externalEffect.create({ data: { ...call, idempotencyKey: randomUUID() } });
    };
    // A call made alongside waits its turn without a card.
    await request();
    const denied = { status: "denied", result: { error: "Nobody answered", expired } };
    const effect = await request(expired ? { ...denied, updatedAt: new Date(at) } : {});
    const { id } = await createThreadMessage(system, {
      threadId: cardThreadId ?? owner.threadId,
      role: "bot",
      botId: owner.botId,
      runId,
      blocks: [
        { kind: "text", text: "Before the card" },
        {
          kind: "ask",
          approvalEffectId: effect.id,
          text,
          status: expired ? "answered" : "pending",
          actions,
          ...(expired ? { answer: "deny", expired, expiredFor: userId } : {}),
        },
      ],
    });
    return id;
  };
  /** Presses Allow where the list says the card is. */
  const allow = async (actor: Actor, { bot, chat, message }: PendingApproval) => {
    const [card] = message.blocks;
    const approvalEffectId = card?.kind === "ask" ? card.approvalEffectId : undefined;
    const press = {
      runId: message.runId!,
      messageId: message.id,
      approvalEffectId,
      answer: "allow",
    };
    const { threads, externalConversations } = as(actor);
    if (chat.kind === "external") {
      const { externalConversationId } = chat;
      return externalConversations.answer({ externalConversationId, ...press });
    }
    if (chat.kind === "group") return threads.answer({ groupId: chat.groupId, ...press });
    return threads.answer({ botId: bot.id, sideThreadId: chat.sideThreadId, ...press });
  };

  beforeEach(async () => {
    const [mine, theirs] = [await identity(), await identity()];
    me = mine.actor;
    botId = mine.botId;
    threadId = await mainThread(botId);
    // Joining the organization also joins its Space, so both people's runs share these chats.
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: me.spaceId } });
    const { userId } = theirs.actor;
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "member", createdAt: new Date() },
    });
    other = { ...theirs.actor, spaceId: me.spaceId };
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await pool.end();
  });

  it("lists each approval the member owes, wherever its card is, and takes the answer there", async () => {
    const owner = { spaceId: me.spaceId, userId: me.userId };
    const mineOnly = { ...owner, memberUserId: me.userId };
    const worker = await newBot(me, "Worker");
    const closed = await newBot(me, "Private");
    const isClosed = { id: closed.botId };
    await system.bot.update({ where: isClosed, data: { conversationMode: "private" } });
    const own = await system.thread.create({ data: { ...mineOnly, memberBotId: closed.botId } });
    const group = await runAsTenant(me, () =>
      createGroupRepos(prisma).createGroup(me, { name: "Ops", botIds: [botId, worker.botId] }),
    );
    const groupThread = await system.thread.findUniqueOrThrow({ where: { groupId: group.id } });
    const { id: sourceMessageId } = await createThreadMessage(system, {
      threadId,
      role: "user",
      authorUserId: me.userId,
      blocks: [{ kind: "text", text: "Look into it" }],
    });
    const side = await system.thread.create({
      data: { ...mineOnly, sideChatOfMessageId: sourceMessageId },
    });
    const helper = await system.thread.create({ data: { ...owner, helperBotId: botId } });
    const room = { provider: "team-chat", workspaceId: "workspace", conversationId: "room" };
    const link = { ...owner, botId, ...room, externalKey: randomUUID(), displayName: "Room" };
    const team = await system.externalConversation.create({
      data: { ...link, thread: { create: owner } },
      include: { thread: true },
    });

    await ask("chat");
    await ask("another bot", worker);
    await ask("private", { botId: closed.botId, threadId: own.id });
    await ask("group", { threadId: groupThread.id });
    await ask("side", { threadId: side.id });
    const background = { threadId: helper.id, trigger: "helper", sourceMessageId };
    await ask("helper", background, { cardThreadId: threadId });
    await ask("ticket", { trigger: "tickets" });
    await ask("team", { threadId: team.thread!.id, trigger: "messaging" });
    // None of these is this member's to answer, or in a chat of this Space they can open.
    await ask("theirs", { userId: other.userId });
    const hidden = await newBot(me, "Hidden");
    await system.bot.update({ where: { id: hidden.botId }, data: { access: "selected" } });
    await ask("bot they cannot see", { userId: other.userId, ...hidden });
    await ask("former shared chat", closed);
    const elsewhere = await runAsTenant(me, () =>
      createSpaceForMember(prisma, { ...me, currentSpaceId: me.spaceId, name: "Elsewhere" }),
    );
    const away = { ...me, spaceId: elsewhere.id };
    await ask("other space", { spaceId: away.spaceId, ...(await newBot(away, "Away")) });

    const { waiting, expired } = await as(me).runs.approvals();
    const mine = ["chat", "another bot", "private", "group", "side", "helper", "ticket", "team"];
    expect(titles(waiting)).toEqual(mine);
    expect(waiting.more).toBe(0);
    expect(expired).toEqual({ cards: [], more: 0 });
    expect(waiting.cards.flatMap(({ chat }) => (chat.kind === "bot" ? [] : chat))).toEqual([
      { kind: "group", groupId: group.id, name: "Ops" },
      { kind: "external", externalConversationId: team.id, name: "Room" },
    ]);
    expect(waiting.cards[4]?.chat).toEqual({ kind: "bot", sideThreadId: side.id });
    expect(titles((await as(other).runs.approvals()).waiting)).toEqual(["theirs"]);
    expect(titles((await as(away).runs.approvals()).waiting)).toEqual(["other space"]);

    // Someone else cannot answer it, and two phones pressing at once answer it once.
    const [first, ...rest] = waiting.cards;
    await expect(allow(other, first!)).rejects.toThrow();
    const presses = await Promise.allSettled([allow(me, first!), allow(me, first!)]);
    expect(presses.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    await expect(allow(me, first!)).rejects.toThrow(CARD_NOT_WAITING_ERROR);
    expect(titles((await as(me).runs.approvals()).waiting)).toEqual(mine.slice(1));
    for (const card of rest) await allow(me, card);
    expect((await as(me).runs.approvals()).waiting.cards).toEqual([]);
    const approved = { status: "approved", spaceId: me.spaceId };
    expect(await system.externalEffect.count({ where: approved })).toBe(mine.length);
  });

  it("keeps an expired approval for a week, until its person asks for it again", async () => {
    const messageId = await ask("yesterday", {}, { expiredAgo: DAY });
    await ask("today", {}, { expiredAgo: 1000 });
    await ask("last week", {}, { expiredAgo: 7 * DAY + 60_000 });
    await ask("theirs", { userId: other.userId }, { expiredAgo: DAY });
    const expired = async (actor: Actor) => titles((await as(actor).runs.approvals()).expired);
    expect(await expired(me)).toEqual(["today", "yesterday"]);
    expect(await expired(other)).toEqual(["theirs"]);
    await as(me).threads.redoApproval({ botId, messageId, text: "Do it again" });
    expect(await expired(me)).toEqual(["today"]);
  });

  it("shows the longest waits first and counts the ones it leaves out", async () => {
    for (let index = 0; index < 52; index += 1) await ask(`card ${index}`);
    const { waiting } = await as(me).runs.approvals();
    expect(titles(waiting)).toEqual(Array.from({ length: 50 }, (_, index) => `card ${index}`));
    expect(waiting.more).toBe(2);
    const missed: string[] = [];
    for (let index = 0; index < 51; index += 1)
      missed.push(await ask("missed", {}, { expiredAgo: index * 1000 }));
    expect((await as(me).runs.approvals()).expired.more).toBe(1);
    await as(me).threads.redoApproval({ botId, messageId: missed[0]!, text: "Do it again" });
    const { cards, more } = (await as(me).runs.approvals()).expired;
    expect([cards.length, more]).toEqual([50, 0]);
  });
});
