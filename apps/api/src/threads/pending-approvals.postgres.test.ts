import { createHmac, randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type {
  Actor,
  AnswerApprovalsInput,
  PendingApproval,
  WaitingApproval,
} from "@rakazo/contracts";
import { PENDING_APPROVALS_MAX } from "@rakazo/contracts";
import { CARD_NOT_WAITING_ERROR, say } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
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
import { listPendingApprovals } from "./pending-approvals.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const DAY = 24 * 60 * 60 * 1000;
const actions = ["allow", "deny"].map((id) => ({ id, label: id }));
type Press = AnswerApprovalsInput["cards"][number];
type AskOptions = {
  cardThreadId?: string;
  expiredAgo?: number;
  /** What the stored call and its card hold beside what every one does. */
  call?: object;
  card?: object;
};

describe.skipIf(!enabled)("runs.approvals (PostgreSQL)", () => {
  const { prisma, pool } = createDb(process.env.DATABASE_URL!);
  const system = asSystem(prisma);
  const events = createThreadEvents(prisma);
  const enqueue = vi.fn();
  const router = createRouter({
    prisma,
    events,
    jobs: { enqueue, cancel: vi.fn(), close: async () => undefined },
    secrets: { load: vi.fn() },
    sandbox: {},
    env: { agentRuntime: "scripted", deploymentModelConfigured: false, approvalCardKey: "key" },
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
  const titles = ({ cards }: { cards: PendingApproval[] }) =>
    cards.map(({ message: { blocks } }) => blocks[0]?.kind === "ask" && blocks[0].text);

  /** A run that asked, with its card in `cardThreadId` or the run's own chat. */
  const ask = async (
    text: string,
    run: Partial<Prisma.RunUncheckedCreateInput> = {},
    { cardThreadId, expiredAgo, call, card }: AskOptions = {},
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
      const base = { spaceId, runId, kind: "shell", request: {}, status: "intended" };
      const data = { ...base, ...settled, idempotencyKey: randomUUID() };
      return system.externalEffect.create({ data });
    };
    // A call made alongside waits its turn without a card.
    await request();
    const denied = { status: "denied", result: { error: "Nobody answered", expired } };
    const effect = await request(expired ? { ...denied, updatedAt: new Date(at) } : call);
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
          ...card,
        },
      ],
    });
    return id;
  };
  const waiting = async (actor: Actor) => (await as(actor).runs.approvals()).waiting.cards;
  const press = ({ bot, chat, message, digest }: WaitingApproval): Press => {
    const at = { runId: message.runId!, messageId: message.id };
    if (chat.kind === "external")
      return { target: { externalConversationId: chat.externalConversationId }, ...at, digest };
    if (chat.kind === "group") return { target: { groupId: chat.groupId }, ...at, digest };
    return { target: { botId: bot.id, sideThreadId: chat.sideThreadId }, ...at, digest };
  };
  /** Presses Allow on one card, where the list says it is. */
  const allow = async (actor: Actor, item: WaitingApproval) => {
    const { target, runId, messageId } = press(item);
    const [card] = item.message.blocks;
    const approvalEffectId = card?.kind === "ask" ? card.approvalEffectId : undefined;
    const input = { runId, messageId, approvalEffectId, answer: "allow" };
    const { threads, externalConversations } = as(actor);
    return "externalConversationId" in target
      ? externalConversations.answer({ ...target, ...input })
      : threads.answer({ ...target, ...input });
  };
  const answerAll = async (actor: Actor, answer: "allow" | "deny", cards: Press[]) => {
    const { results } = await as(actor).runs.answerApprovals({ answer, cards });
    expect(results.map(({ messageId }) => messageId)).toEqual(cards.map((card) => card.messageId));
    return results.map(({ outcome }) => outcome);
  };
  const anotherSpace = async () => {
    const space = { ...me, currentSpaceId: me.spaceId, name: "Elsewhere" };
    return { ...me, spaceId: (await createSpaceForMember(system, space)).id };
  };
  const effects = (status: string, kind?: string) =>
    system.externalEffect.count({ where: { spaceId: me.spaceId, status, kind } });

  beforeEach(async () => {
    enqueue.mockClear();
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

    const background = { threadId: helper.id, trigger: "helper", sourceMessageId };
    const askEverywhere = async () => {
      await ask("chat");
      await ask("another bot", worker);
      await ask("private", { botId: closed.botId, threadId: own.id });
      await ask("group", { threadId: groupThread.id });
      await ask("side", { threadId: side.id });
      await ask("helper", background, { cardThreadId: threadId });
      await ask("ticket", { trigger: "tickets" });
      await ask("team", { threadId: team.thread!.id, trigger: "messaging" });
    };
    await askEverywhere();
    // None of these is this member's to answer, or in a chat of this Space they can open.
    await ask("theirs", { userId: other.userId });
    const hidden = await newBot(me, "Hidden");
    await system.bot.update({ where: { id: hidden.botId }, data: { access: "selected" } });
    await ask("bot they cannot see", { userId: other.userId, ...hidden });
    await ask("former shared chat", closed);
    const away = await anotherSpace();
    await ask("other space", { spaceId: away.spaceId, ...(await newBot(away, "Away")) });

    const { waiting: list, expired } = await as(me).runs.approvals();
    const mine = ["chat", "another bot", "private", "group", "side", "helper", "ticket", "team"];
    expect(titles(list)).toEqual(mine);
    expect(list.more).toBe(0);
    expect(expired).toEqual({ cards: [], more: 0 });
    expect(list.cards.flatMap(({ chat }) => (chat.kind === "bot" ? [] : chat))).toEqual([
      { kind: "group", groupId: group.id, name: "Ops" },
      { kind: "external", externalConversationId: team.id, name: "Room" },
    ]);
    expect(list.cards[4]?.chat).toEqual({ kind: "bot", sideThreadId: side.id });
    expect(titles((await as(other).runs.approvals()).waiting)).toEqual(["theirs"]);
    expect(titles((await as(away).runs.approvals()).waiting)).toEqual(["other space"]);

    // Someone else cannot answer it, and two phones pressing at once answer it once.
    const [first, ...rest] = list.cards;
    await expect(allow(other, first!)).rejects.toThrow();
    const presses = await Promise.allSettled([allow(me, first!), allow(me, first!)]);
    expect(presses.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    await expect(allow(me, first!)).rejects.toThrow(CARD_NOT_WAITING_ERROR);
    expect(titles((await as(me).runs.approvals()).waiting)).toEqual(mine.slice(1));
    for (const card of rest) await allow(me, card);
    expect(await waiting(me)).toEqual([]);
    expect(await effects("approved")).toBe(mine.length);

    // One press reaches the same chats.
    await askEverywhere();
    const denied = await answerAll(me, "deny", (await waiting(me)).map(press));
    expect(denied).toEqual(mine.map(() => "done"));
    expect(await waiting(me)).toEqual([]);
    expect(await effects("denied")).toBe(mine.length);
  });

  it("allows several cards at once only where the server says so, and denies any", async () => {
    const reminder = { kind: "create_reminder" };
    const event = (source: string) => ({
      kind: "create_calendar_event",
      request: { calendar: { source, accountId: "a", calendarId: "c" } },
    });
    // A field from a later release is not shown, so it does not change what the digest stands for.
    await ask("reminder", {}, { call: reminder, card: { later: true } });
    await ask("space", {}, { call: { kind: "create_space" } });
    await ask("on the phone", {}, { call: event("device") });
    await ask("on a connected account", {}, { call: event("connected") });
    await ask("archive", {}, { call: { kind: "archive_bot" } });
    await ask("shell");
    await ask("a tool added later", {}, { call: { kind: "tool_added_later" } });
    await ask("cut short…", {}, { call: reminder });
    await ask("partly hidden", {}, { call: reminder, card: { detail: "Notes: [redacted]" } });
    const list = await waiting(me);
    expect(list.map(({ together }) => together)).toEqual([..."111------"].map((c) => c === "1"));
    const cards = list.map(press);
    const each = (first: string, last: string) => [
      ...Array.from({ length: 3 }, () => first),
      ...Array.from({ length: 6 }, () => last),
    ];
    expect(await answerAll(me, "allow", cards)).toEqual(each("done", "single"));
    expect(await effects("approved")).toBe(3);
    expect(titles({ cards: await waiting(me) })).toEqual(titles({ cards: list.slice(3) }));
    // Sent again, as after a lost connection, it settles nothing twice.
    expect(await answerAll(me, "allow", cards)).toEqual(each("settled", "single"));
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(await answerAll(me, "deny", cards)).toEqual(each("settled", "done"));
    expect([await effects("approved"), await effects("denied")]).toEqual([3, 6]);
  });

  it("keeps a temporary chat's card out of the list, and answers it only in that chat", async () => {
    await ask("chat");
    const { id: sourceMessageId } = await createThreadMessage(system, {
      threadId,
      role: "bot",
      botId,
      blocks: [{ kind: "text", text: "Hello" }],
    });
    const temporary = await system.thread.create({
      data: {
        spaceId: me.spaceId,
        userId: me.userId,
        memberUserId: me.userId,
        sideChatOfMessageId: sourceMessageId,
        temporaryUntil: new Date(Date.now() + DAY),
      },
    });
    const inChat = { threadId: temporary.id };
    const messageId = await ask("yellow giraffe", inChat);
    await ask("expired giraffe", inChat, { expiredAgo: 1000 });

    const listed = await as(me).runs.approvals();
    expect(titles(listed.waiting)).toEqual(["chat"]);
    expect(listed.expired.cards).toEqual([]);
    // 목록이 주는 요약값이 없으므로, id를 알아도 여럿을 함께 답할 때 끼워 넣지 못한다.
    const { runId } = await system.message.findUniqueOrThrow({ where: { id: messageId } });
    const target = { botId, sideThreadId: temporary.id };
    const [{ digest }] = listed.waiting.cards as [WaitingApproval];
    const card = { target, runId: runId!, messageId, digest };
    for (const answer of ["allow", "deny"] as const)
      expect(await answerAll(me, answer, [card])).toEqual(["changed"]);
    expect(await system.run.count({ where: { ...inChat, status: "waiting_input" } })).toBe(1);

    await as(me).threads.answer({ ...target, runId: runId!, messageId, answer: "deny" });
    expect(await system.run.count({ where: { ...inChat, status: "waiting_input" } })).toBe(0);
  });

  it("skips a card whose content or call changed after it was listed", async () => {
    const call = { kind: "create_reminder", request: { title: "Milk" } };
    for (const name of ["request", "tool", "actions", "card", "same"])
      await ask(name, {}, { call });
    const list = await waiting(me);
    const changes = [{ request: { title: "Eggs" } }, { kind: "create_space" }];
    for (const [index, data] of [...changes, { batchActions: ["SEND"] }].entries()) {
      const [card] = list[index]!.message.blocks;
      const id = card?.kind === "ask" ? card.approvalEffectId : undefined;
      await system.externalEffect.update({ where: { id }, data });
    }
    const { id, blocks } = list[3]!.message;
    const edited = blocks.map((block) => ({ ...block, detail: "Every day" }));
    await system.message.update({ where: { id }, data: { blocks: edited } });
    for (const answer of ["allow", "deny"] as const)
      expect((await answerAll(me, answer, list.map(press))).slice(0, 4)).toEqual(
        Array.from({ length: 4 }, () => "changed"),
      );
    expect(await effects("approved")).toBe(1);
    // Listed again, each is what its reader now sees.
    const fresh = (await waiting(me)).map(press);
    expect(await answerAll(me, "allow", fresh)).toEqual(fresh.map(() => "done"));
  });

  it("hashes the places of a card's sentences, and lists a card whose places are broken", async () => {
    const call = { kind: "create_space", request: { name: "Trip" } };
    const words = { text: say("createSpace", "Trip").marks };
    for (const card of [{}, { words }, { words: { text: "broken" } }])
      await ask("Create space “Trip”?", {}, { call, card });
    const list = await waiting(me);
    const stored = list.map(({ message }) => message.blocks[0] as Record<string, unknown>);
    expect(stored.map((card) => card.words)).toEqual([undefined, words, {}]);
    // An older server hashed the same of a card that has no places.
    const old = { card: stored[0], ...call, batchActions: null };
    const digest = createHmac("sha256", "key").update(stableJsonValue(old)).digest("base64url");
    expect(list[0]!.digest).toBe(digest);
    expect(list.map(({ together }) => together)).toEqual([true, true, true]);

    const { id, blocks } = list[1]!.message;
    const moved = [{ ...blocks[0], words: { text: [{ ...words.text[0], say: "allow" }] } }];
    await system.message.update({ where: { id }, data: { blocks: moved } });
    expect(await answerAll(me, "allow", list.map(press))).toEqual(["done", "changed", "done"]);
  });

  it("refuses the cards that answering alone refuses, and any that asks for no yes or no", async () => {
    const call = { kind: "create_reminder" };
    const [closed, gone] = [await newBot(me, "Private"), await newBot(me, "Gone")];
    await ask("theirs", { userId: other.userId }, { call });
    await ask("chat made private", closed, { call });
    await ask("archived bot", gone, { call });
    const away = await anotherSpace();
    await ask("other space", { spaceId: away.spaceId, ...(await newBot(away, "Away")) }, { call });
    const list = [...(await waiting(other)), ...(await waiting(me)), ...(await waiting(away))];
    const where = (id: string) => ({ where: { id } });
    await system.bot.update({ ...where(closed.botId), data: { conversationMode: "private" } });
    await system.bot.update({ ...where(gone.botId), data: { archivedAt: new Date() } });
    for (const card of list) await expect(allow(me, card)).rejects.toThrow();
    const refused = ["settled", "settled", "missing", "missing"];
    expect(await answerAll(me, "allow", list.map(press))).toEqual(refused);
    expect(await answerAll(me, "deny", list.map(press))).toEqual(refused);

    const plain = { approvalEffectId: undefined, actions: undefined };
    for (const card of [plain, { ...plain, input: "secret" }]) {
      const messageId = await ask("a question", {}, { card });
      const { runId } = await system.message.findUniqueOrThrow(where(messageId));
      const asked = { target: { botId }, runId: runId!, messageId, digest: "" };
      expect(await answerAll(me, "deny", [asked])).toEqual(["single"]);
      expect((await system.run.findUniqueOrThrow(where(runId!))).status).toBe("waiting_input");
    }
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("settles each card once for two devices, and goes on past one that fails", async () => {
    const call = { kind: "create_reminder" };
    for (let index = 0; index < 6; index += 1) await ask(`card ${index}`, {}, { call });
    const cards = (await waiting(me)).map(press);
    const devices = await Promise.all([
      answerAll(me, "allow", cards),
      answerAll(me, "allow", cards),
    ]);
    expect(cards.map((_, index) => devices.map((device) => device[index]).sort())).toEqual(
      cards.map(() => ["done", "settled"]),
    );
    expect(enqueue).toHaveBeenCalledTimes(6);

    for (const name of ["first", "second", "third"]) await ask(name, {}, { call });
    const more = (await waiting(me)).map(press);
    const { answerRunInput } = events;
    let [now, most] = [0, 0];
    const settling = vi.spyOn(events, "answerRunInput").mockImplementation(async (input) => {
      now += 1;
      most = Math.max(most, now);
      return answerRunInput(input).finally(() => {
        now -= 1;
      });
    });
    settling.mockRejectedValueOnce(new Error("The database is away"));
    expect(await answerAll(me, "allow", more)).toEqual(["failed", "done", "done"]);
    expect(await answerAll(me, "allow", more)).toEqual(["done", "settled", "settled"]);
    expect(most).toBe(1);
    settling.mockRestore();

    const { answerApprovals } = as(me).runs;
    const tooMany = Array.from({ length: PENDING_APPROVALS_MAX + 1 }, () => cards[0]!);
    await expect(answerApprovals({ answer: "deny", cards: tooMany })).rejects.toThrow();
    await expect(answerApprovals({ answer: "always" as "allow", cards })).rejects.toThrow();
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

  it("forgets a cleared chat's expired approvals, and still redoes another chat's", async () => {
    const elsewhere = await newBot(me, "Elsewhere");
    for (let index = 0; index < 51; index += 1) await ask("cleared", {}, { expiredAgo: index });
    const messageId = await ask("kept", elsewhere, { expiredAgo: DAY });
    await runAsTenant(me, () => events.clearThread({ spaceId: me.spaceId, threadId, botId }));

    const { expired } = await as(me).runs.approvals();
    expect([titles(expired), expired.more]).toEqual([["kept"], 0]);
    await as(me).threads.redoApproval({ botId: elsewhere.botId, messageId, text: "Do it again" });
    expect((await as(me).runs.approvals()).expired.cards).toEqual([]);
  });

  it("counts every wait left out when one is answered between the two reads", async () => {
    for (let index = 0; index < 52; index += 1) await ask(`card ${index}`);
    const all = await system.run.findMany({
      where: { userId: me.userId, status: "waiting_input" },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    });
    const beyond = all.slice(50).map(({ id }) => id);
    const answering = prisma.$extends({
      query: {
        run: {
          async findMany({ args, query }) {
            const found = await query(args);
            // The read of the cards, which looks one past what it lists.
            if (args.take === 51)
              await system.run.update({ where: { id: all[0]!.id }, data: { status: "running" } });
            return found;
          },
        },
      },
    });
    const env = { approvalCardKey: "key" };
    const deps = { prisma: answering as unknown as typeof prisma, env };
    const { waiting } = await runAsTenant(me, () => listPendingApprovals(deps, me));
    expect([...waiting.moreRunIds!].sort()).toEqual(beyond.sort());
  });

  it("shows the longest waits first and counts the ones it leaves out", async () => {
    for (let index = 0; index < 52; index += 1) await ask(`card ${index}`);
    const { waiting } = await as(me).runs.approvals();
    expect(titles(waiting)).toEqual(Array.from({ length: 50 }, (_, index) => `card ${index}`));
    expect(waiting.more).toBe(2);
    const listed = new Set(waiting.cards.map(({ message }) => message.runId));
    const all = await system.run.findMany({
      where: { userId: me.userId, status: "waiting_input" },
    });
    const further = all.map(({ id }) => id).filter((id) => !listed.has(id));
    expect([...waiting.moreRunIds!].sort()).toEqual(further.sort());
    const missed: string[] = [];
    for (let index = 0; index < 51; index += 1)
      missed.push(await ask("missed", {}, { expiredAgo: index * 1000 }));
    expect((await as(me).runs.approvals()).expired.more).toBe(1);
    await as(me).threads.redoApproval({ botId, messageId: missed[0]!, text: "Do it again" });
    const { cards, more } = (await as(me).runs.approvals()).expired;
    expect([cards.length, more]).toEqual([50, 0]);
  });
});
