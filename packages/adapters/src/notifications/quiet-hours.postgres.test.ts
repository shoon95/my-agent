import { randomUUID } from "node:crypto";
import type { NotificationMessage, NotificationProvider } from "@rakazo/adapter-kit";
import { quietHoursEndJob } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  clearThreadReads,
  closeTemporaryChat,
  createDb,
  createThreadEvents,
  createThreadMessage,
  markThreadReadFor,
  setThreadSnoozeFor,
  setThreadUnreadFor,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { failRunBeforeTurn } from "../runs/lifecycle/run-lifecycle.js";
import { notifyMemberMessage, notifyRun } from "../runs/lifecycle/run-notifications.js";
import { pauseForAnswer } from "../runs/turn/run-turn-pause.js";
import { createBackgroundJobHandlers } from "../runs/wakeups/background-job-handlers.js";
import { GraphileJobPublisher, GraphileJobWorkerHost } from "../runs/wakeups/wakeup.js";
import { createPushDelivery } from "../server/server-foundation.js";
import { ExpoPushProvider } from "./expo-push.js";
import { sendHeldPushes } from "./quiet-hours.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && url ? describe : describe.skip;

// Ada is quiet from 23:00 to 07:00; Bea shares her Space and set nothing. The clock is moved
// through past nights, so a job is due for the worker as soon as one runs.
describePostgres("quiet hours (PostgreSQL)", () => {
  const suffix = randomUUID();
  const ada = `quiet-ada-${suffix}`;
  const bea = `quiet-bea-${suffix}`;
  const spaceId = `quiet-space-${suffix}`;
  const night = "2026-12-20T14:30:00Z"; // 23:30 in Seoul
  const morning = "2026-12-20T22:00:00Z"; // 07:00
  /** A run, for the chat it is in. */
  type Chat = Awaited<ReturnType<typeof startRun>>;
  type Push = { to: string; title: string; body: string; data: Record<string, string> };
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let publisher: GraphileJobPublisher;
  let push: Awaited<ReturnType<typeof createPushDelivery>>;
  let deps: ExecutorDeps;
  let endQuietHours: () => Promise<void>;
  let planner: Chat;
  let scout: Chat;
  let sent: Push[] = [];
  let expoStatus = 200;

  const token = (userId: string) => `ExponentPushToken[${userId}]`;
  const pushesTo = (userId: string) => sent.filter((one) => one.to === token(userId));
  const news = (chats: number) => `그동안 새 소식이 온 대화가 ${chats}개 있어요.`;
  const at = (time: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(time) });
  const setHours = (start: number | null, end: number | null, timezone = "Asia/Seoul") =>
    prisma.user.update({
      where: { id: ada },
      data: { quietHoursStart: start, quietHoursEnd: end, timezone },
    });
  const jobKey = `quiet-hours.end:${ada}`;
  async function jobTimes() {
    const sql = "SELECT run_at FROM graphile_worker.jobs WHERE key = $1";
    const { rows } = await db.pool.query<{ run_at: Date }>(sql, [jobKey]);
    return rows.map((row) => row.run_at.toISOString());
  }

  const owned = { spaceId, userId: ada };
  async function startRun(botId: string, threadId: string, status = "running", owner = owned) {
    const ids = { ...owner, botId, threadId };
    const task = await prisma.task.create({ data: { ...ids, prompt: "work", status } });
    const attempts = { create: { fence: 1, status } };
    const lease = { leaseOwner: "worker", leaseFence: 1, attempts };
    return prisma.run.create({
      data: { ...ids, ...lease, taskId: task.id, trigger: "routine", status },
      include: { attempts: true },
    });
  }

  beforeAll(async () => {
    db = createDb(url!);
    prisma = asSystem(db.prisma);
    const now = new Date();
    await prisma.organization.create({
      data: { id: spaceId, name: "Quiet", slug: spaceId, createdAt: now },
    });
    await prisma.space.create({ data: { id: spaceId, organizationId: spaceId, name: "Quiet" } });
    publisher = new GraphileJobPublisher(db.pool);
    push = await createPushDelivery({
      prisma,
      jobs: publisher,
      encryptionKey: "offline-push-encryption-key",
      expoAccessToken: undefined,
      apnsVoip: undefined,
    });
    for (const id of [ada, bea]) {
      await prisma.user.create({
        data: { id, name: id, email: `${id}@example.test`, locale: id === ada ? "ko" : "en" },
      });
      const membership = { id, organizationId: spaceId, userId: id, role: "member" };
      await prisma.member.create({ data: { ...membership, createdAt: now } });
      await prisma.spaceMember.create({ data: { ...membership, spaceId, createdAt: now } });
      await prisma.session.create({
        data: { id, token: id, userId: id, expiresAt: new Date("2099-01-01") },
      });
      await push.pushTokens.save(id, token(id), id);
    }
    const chat = async (name: string) => {
      const bot = await prisma.bot.create({
        data: { ...owned, name, color: "blue", thread: { create: owned } },
        include: { thread: true },
      });
      return startRun(bot.id, bot.thread!.id, "completed");
    };
    planner = await chat("Planner");
    scout = await chat("Scout");
    const events = createThreadEvents(prisma);
    const server = { prisma, jobs: publisher, events, notifications: push.notifications };
    deps = { ...server, executor: {} } as unknown as ExecutorDeps;
    const handlers = createBackgroundJobHandlers(deps as never);
    endQuietHours = async () => handlers["quiet-hours.end"]({ userId: ada });
    // Installs the job schema that a push held in a transaction adds to.
    await publisher.enqueue(quietHoursEndJob("nobody", new Date("2099-01-01")));
  });
  beforeEach(async () => {
    sent = [];
    expoStatus = 200;
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      if (expoStatus !== 200) return new Response("{}", { status: expoStatus });
      sent.push(JSON.parse(init.body));
      return Response.json({ data: { status: "ok" } });
    });
    await prisma.threadRead.deleteMany({ where: { spaceId } });
    await prisma.message.deleteMany({ where: { thread: { spaceId } } });
    await db.pool.query("SELECT graphile_worker.remove_job($1)", [jobKey]);
    await setHours(23 * 60, 7 * 60);
    at(night);
  });
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    if (!db) return;
    await publisher.close();
    await prisma.organization.deleteMany({ where: { id: spaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [ada, bea] } } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  const notify = (chat: Chat, kind: NotificationMessage["kind"], messageId?: string) => {
    const { botId, threadId } = chat;
    return notifyRun(deps, chat, { kind, messageId, title: "Bot", body: "News", botId, threadId });
  };
  const blocks = [{ kind: "text" as const, text: "News" }];
  const say = async ({ threadId, botId }: Chat) =>
    (await createThreadMessage(prisma, { threadId, botId, role: "bot", blocks })).id;
  const reply = async (chat: Chat) => notify(chat, "completion", await say(chat));
  const reader = ({ threadId }: Chat) => ({ ...owned, threadId });
  const read = (chat: Chat) => markThreadReadFor(prisma, reader(chat));
  const unread = () => prisma.threadRead.count({ where: { userId: ada, unread: true } });
  /** What she has been told once the quiet hours are over. */
  async function toldBy(time = morning) {
    at(time);
    await endQuietHours();
    return pushesTo(ada).map((one) => one.body);
  }
  const sendThrough = (send: NotificationProvider["send"]) => {
    const notifications = { ...push.notifications, send } as NotificationProvider;
    return sendHeldPushes({ prisma, jobs: publisher, notifications }, ada);
  };
  /** Has `count` callers of `work` wait for a write to her read state, then lets them go on. */
  async function behindWrite(data: object, count: number, work: () => unknown) {
    let done: unknown;
    await prisma.$transaction(async (tx) => {
      await tx.threadRead.updateMany({ where: { userId: ada }, data });
      done = work();
      const waiting = `SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()`;
      await vi.waitFor(async () => expect((await db.pool.query(waiting)).rowCount).toBe(count));
    });
    await done;
  }

  /** Runs due jobs as `count` servers would, until this person's job is gone. */
  async function runWorkers(count = 1) {
    const host = () => new GraphileJobWorkerHost(db.pool, { pollInterval: 20 });
    const hosts = Array.from({ length: count }, host);
    try {
      await Promise.all(hosts.map((host) => host.start({ "quiet-hours.end": endQuietHours })));
      await vi.waitFor(async () => expect(await jobTimes()).toEqual([]), { timeout: 10_000 });
    } finally {
      await Promise.all(hosts.map((host) => host.stop()));
    }
  }

  it("sends nothing at 23:30 and one push for two chats at 07:00", async () => {
    await reply(planner);
    at("2026-12-20T14:40:00Z");
    await reply(scout);
    expect(pushesTo(ada)).toEqual([]);
    // Someone else in the same Space hears as before.
    expect(pushesTo(bea)).toHaveLength(2);
    expect(await jobTimes()).toEqual(["2026-12-20T22:00:00.000Z"]);
    at(morning);
    await runWorkers();
    expect(pushesTo(ada)).toMatchObject([
      {
        title: "방해 금지 시간이 끝났어요",
        body: news(2),
        badge: 2,
        data: { kind: "completion", botId: scout.botId, threadId: scout.threadId },
      },
    ]);
    expect(await toldBy()).toHaveLength(1);
  });

  it("leaves out what was read, and stays silent when all of it was", async () => {
    await reply(planner);
    await reply(scout);
    await read(scout);
    expect(await toldBy()).toEqual([news(1)]);
    expect(pushesTo(ada)[0]?.data.threadId).toBe(planner.threadId);

    at(night);
    await reply(scout);
    await read(planner);
    await read(scout);
    expect(await toldBy()).toHaveLength(1);
  });

  it.each([
    ["opened it", read],
    ["marked it as read", (chat: Chat) => setThreadUnreadFor(prisma, reader(chat), false)],
    [
      "wrote in it",
      ({ threadId }: Chat) =>
        createThreadMessage(prisma, { threadId, role: "user", authorUserId: ada, blocks }),
    ],
    [
      "had it snoozed and cleared",
      async (chat: Chat) => {
        await setThreadSnoozeFor(prisma, reader(chat), new Date("2099-01-01"));
        await prisma.$transaction((tx) => clearThreadReads(tx, chat.threadId));
        await setThreadSnoozeFor(prisma, reader(chat), null);
      },
    ],
  ])("forgets a question once they %s", async (_how, see) => {
    await notify(planner, "help", await say(planner));
    await see(planner);
    await say(planner); // Unread again, without a push.
    expect(await toldBy()).toEqual([]);

    at(night);
    await notify(planner, "help", await say(planner));
    await see(planner);
    await reply(planner);
    expect(await toldBy()).toEqual([news(1)]);
    expect(pushesTo(ada)[0]?.data.kind).toBe("completion");
  });

  it("counts a chat once, and not one that was unread but never held", async () => {
    await say(planner); // As a muted bot's reply: unread, without a push.
    await reply(scout);
    await reply(scout);
    expect(await toldBy()).toEqual([news(1)]);
  });

  it("tells once when the server was off at the end, but not in the next quiet hours", async () => {
    await reply(planner);
    expect(await toldBy("2026-12-21T14:10:00Z")).toEqual([]); // 23:10 the next day
    expect(await jobTimes()).toEqual(["2026-12-21T22:00:00.000Z"]);
    at("2026-12-22T00:00:00Z"); // 09:00 the day after
    await runWorkers();
    expect(pushesTo(ada)).toHaveLength(1);
  });

  it("tells once with two servers", async () => {
    await reply(planner);
    at(morning);
    await runWorkers(2);
    expect(pushesTo(ada)).toHaveLength(1);

    // A setting saved while the job runs can start a second one beside it: hold both at the rows.
    at(night);
    await reply(scout);
    at(morning);
    const both = () => Promise.all([endQuietHours(), endQuietHours()]);
    await behindWrite({ unread: true }, 2, both);
    expect(pushesTo(ada)).toHaveLength(2);
  });

  it.each([
    ["forward", "2026-03-08T04:30:00Z", "2026-03-08T11:00:00.000Z"],
    ["back", "2026-11-01T03:30:00Z", "2026-11-01T12:00:00.000Z"],
  ])("ends at 07:00 in New York the night clocks go %s", async (_way, start, end) => {
    await setHours(23 * 60, 7 * 60, "America/New_York");
    at(start);
    await reply(planner);
    expect(pushesTo(ada)).toEqual([]);
    expect(await jobTimes()).toEqual([end]);
    expect(await toldBy(end)).toEqual([news(1)]);
  });

  it("follows hours moved later, and tells at once when they are turned off", async () => {
    await reply(planner);
    await reply(scout);
    await setHours(23 * 60, 8 * 60);
    expect(await toldBy()).toEqual([]);
    expect(await jobTimes()).toEqual(["2026-12-20T23:00:00.000Z"]);
    await setHours(null, null);
    await runWorkers();
    expect(pushesTo(ada)).toMatchObject([{ body: news(2) }]);
  });

  it("tells of every chat when the next quiet hours start as it is sent", async () => {
    await reply(planner);
    await reply(scout);
    at(morning);
    await sendThrough(async (...args) => {
      at("2026-12-21T14:00:00Z");
      await push.notifications.send(...args);
    });
    expect(pushesTo(ada).map((one) => one.body)).toEqual([news(2)]);
  });

  it("keeps what it held when the push fails, for the next try", async () => {
    await reply(planner);
    expoStatus = 400;
    await expect(toldBy()).rejects.toThrow();
    expoStatus = 200;
    expect(await toldBy()).toEqual([news(1)]);

    // But not for a chat they read meanwhile.
    at(night);
    await reply(planner);
    at(morning);
    const offline = sendThrough(async () => {
      await read(planner);
      throw new Error("offline");
    });
    await expect(offline).rejects.toThrow("offline");
    await say(planner);
    expect(await toldBy()).toHaveLength(1);
  });

  it("opens the chat that needs an answer first", async () => {
    await notify(planner, "help");
    await reply(planner);
    at("2026-12-20T14:40:00Z");
    await reply(scout);
    await toldBy();
    expect(pushesTo(ada)).toMatchObject([
      { priority: "high", data: { kind: "help", threadId: planner.threadId } },
    ]);
  });

  it("tells of a run that failed 40 seconds after they read a reply in its chat", async () => {
    await say(planner);
    await read(planner);
    at("2026-12-20T14:30:40Z");
    const run = await startRun(planner.botId, planner.threadId);
    const lease = { attemptId: run.attempts[0]!.id, workerId: "worker", fence: 1 };
    await failRunBeforeTurn(deps, run, "Planner", lease, "The model is not available.");
    expect(pushesTo(ada)).toEqual([]);
    expect(await toldBy()).toEqual([news(1)]);
  });

  it("holds no push about a message they have read, from a bot or someone else", async () => {
    const messageId = await say(planner);
    const hers = { threadId: scout.threadId, role: "user" as const, authorUserId: bea, blocks };
    const { id } = await createThreadMessage(prisma, hers);
    await read(planner);
    await read(scout);
    at("2026-12-20T14:40:00Z");
    await notify(planner, "completion", messageId);
    await notifyMemberMessage(deps, { ...hers, spaceId, text: "News", messageId: id });
    expect(await unread()).toBe(0);
    expect(await toldBy()).toEqual([]);
  });

  it("leaves a chat read when they saw its question as it was asked", async () => {
    const run = await startRun(planner.botId, planner.threadId);
    const { pauseRunForInput } = deps.events;
    vi.spyOn(deps.events, "pauseRunForInput").mockImplementation(async (input) => {
      const paused = await pauseRunForInput(input);
      await read(planner);
      return paused;
    });
    const attempt = { deps, run, runId: run.id, attempt: run.attempts[0], secrets: [] };
    const ctx = {
      ...{ ...attempt, workerId: "worker", fence: 1, state: { reply: {}, effects: {} } },
      bot: { id: run.botId, name: "Planner" },
      thread: { id: run.threadId },
      computer: { checkpoint: { flush: async () => undefined } },
      settleRunningHelpers: async () => undefined,
    } as unknown as RunContext;
    await pauseForAnswer(ctx, { type: "ask", text: "Which one?" });
    expect(await prisma.message.count({ where: { runId: run.id } })).toBe(1);
    expect(await unread()).toBe(0);
  });

  it("leaves a chat read when they read it while its push was being held", async () => {
    const messageId = await say(planner);
    const seen = { unread: false, lastReadSeq: 99 };
    await behindWrite(seen, 1, () => notify(planner, "completion", messageId));
    expect(await unread()).toBe(0);
    await say(planner);
    expect(await toldBy()).toEqual([]);
  });

  it("counts side chats and team chats, also for a desktop app that is open", async () => {
    const { botId } = planner;
    const sideChatOfMessageId = await say(planner);
    const side = await prisma.thread.create({
      data: { ...owned, memberUserId: ada, sideChatOfMessageId },
    });
    const key = { provider: "slack", workspaceId: suffix, externalKey: suffix };
    const team = await prisma.externalConversation.create({
      data: { ...owned, ...key, botId, conversationId: suffix, thread: { create: owned } },
      include: { thread: true },
    });
    await notify(await startRun(botId, side.id), "completion");
    // 모아 보낸 알림도 봇의 본 대화가 아니라 곁가지를 연다.
    const sideOnly = vi.fn(async (_notice: object) => undefined);
    const events = { publishChatAlert: vi.fn(async () => undefined) };
    at(morning);
    await sendHeldPushes(
      { prisma, jobs: publisher, events, notifications: { send: sideOnly } } as never,
      ada,
    );
    const beside = { threadId: side.id, sideThreadId: side.id };
    expect(sideOnly.mock.calls[0]?.[0]).toMatchObject(beside);
    expect(events.publishChatAlert.mock.calls).toMatchObject([[ada, beside]]);
    at(night);
    await notify(await startRun(botId, side.id), "completion");
    await notify(await startRun(botId, team.thread!.id), "help");
    const desktop = { send: vi.fn(async () => "sent" as const) };
    await push.pushTokens.saveDesktop(ada, "a1", ada);
    const live = { spaceId, since: new Date(), until: new Date("2099-01-01") };
    await push.pushTokens.markDesktopLive(ada, ada, live);
    at(morning);
    const notifications = new ExpoPushProvider(push.pushTokens, { desktop });
    await sendHeldPushes({ prisma, jobs: publisher, notifications }, ada);
    // Its question is answered on the team chat's own page.
    const summary = expect.objectContaining({ body: news(2), externalConversationId: team.id });
    expect(desktop.send).toHaveBeenCalledExactlyOnceWith("a1", summary, spaceId, false);
  });

  it("holds nothing about a temporary chat they have read, and tells nothing once it ended", async () => {
    const temporaryUntil = new Date("2099-01-01");
    const { id } = await prisma.thread.create({
      data: {
        ...owned,
        memberUserId: ada,
        sideChatOfMessageId: await say(planner),
        temporaryUntil,
      },
    });
    const chat = await startRun(planner.botId, id);
    const messageId = await say(chat);
    await Promise.all([planner, chat].map(read));
    await notify(chat, "completion", messageId);
    expect(await unread()).toBe(0);

    await reply(chat);
    const held = await prisma.threadRead.findFirstOrThrow({ where: { threadId: id } });
    expect(held).toMatchObject({ unread: true, heldPush: "completion" });
    await closeTemporaryChat(prisma, owned, id);
    expect(await toldBy()).toEqual([]);
  });

  it("leaves out chats that were archived or snoozed since, but not a snoozed question", async () => {
    await reply(planner);
    await reply(scout);
    await setThreadSnoozeFor(prisma, reader(planner), new Date("2099-01-01"));
    await prisma.bot.update({ where: { id: scout.botId }, data: { archivedAt: new Date() } });
    expect(await toldBy()).toEqual([]);
    await prisma.bot.update({ where: { id: scout.botId }, data: { archivedAt: null } });

    at(night);
    await notify(planner, "help");
    expect(await toldBy()).toEqual([news(1)]);
  });

  it("pushes at 23:30 as before without the setting", async () => {
    await setHours(null, null);
    await reply(planner);
    expect(pushesTo(ada)).toMatchObject([{ title: "Bot", body: "News" }]);
    expect(await jobTimes()).toEqual([]);
    expect(await prisma.threadRead.count({ where: { heldPush: { not: null } } })).toBe(0);
  });

  it("tells an open web tab in each Space once, when the push got through", async () => {
    const id = `quiet-other-${suffix}`;
    const elsewhere = { spaceId: id, userId: ada };
    await prisma.space.create({ data: { id, organizationId: spaceId, name: "Elsewhere" } });
    const membership = { ...elsewhere, organizationId: spaceId, role: "member" };
    await prisma.spaceMember.create({ data: { ...membership, id, createdAt: new Date() } });
    const thread = { create: elsewhere };
    const helper = { ...elsewhere, name: "Helper", color: "blue", thread };
    const bot = await prisma.bot.create({ data: helper, include: { thread: true } });
    const published = vi.spyOn(deps.events, "publishChatAlert").mockResolvedValue();
    const told = () => published.mock.calls.filter(([, alert]) => alert.afterQuietHours);
    await reply(await startRun(bot.id, bot.thread!.id, "completed", elsewhere));
    await reply(planner);
    at("2026-12-20T14:40:00Z");
    await reply(scout);
    expoStatus = 400;
    await expect(toldBy()).rejects.toThrow();
    expect(told()).toEqual([]);
    expoStatus = 200;
    await toldBy();
    const summary = { title: "방해 금지 시간이 끝났어요", body: news(3) };
    expect(told()).toMatchObject([
      [ada, { ...summary, spaceId, threadId: scout.threadId }],
      [ada, { ...summary, spaceId: id, threadId: bot.thread!.id }],
    ]);

    // Also with no phone, and not for a chat they have read.
    await prisma.pushRegistration.deleteMany({ where: { userId: ada } });
    at(night);
    await reply(scout);
    await toldBy();
    expect(told()).toHaveLength(3);
    at(night);
    await reply(scout);
    await read(scout);
    await toldBy();
    expect(told()).toHaveLength(3);
    // An open desktop app leaves it to the push, unless no device got one.
    expect(told().map(([, alert]) => alert.unpushed)).toEqual([undefined, undefined, true]);
  });
});
