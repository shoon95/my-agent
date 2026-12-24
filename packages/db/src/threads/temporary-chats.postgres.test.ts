import { randomUUID } from "node:crypto";
import type { RealtimeFanout } from "@rakazo/adapter-kit";
import { MAX_OPEN_TEMPORARY_CHATS } from "@rakazo/contracts";
import { createLogger, createTestSink, getLogger, installLogger } from "@rakazo/logging";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb, createPool } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { accountPreferencesChangesScope, spaceChangesTopic } from "../spaces/space-changes.js";
import { clearThread } from "./events.js";
import { createThreadMessageInTransaction } from "./messages.js";
import {
  closeTemporaryChat,
  deleteEndedTemporaryChat,
  deleteEndedTemporaryChats,
  openTemporaryChat,
} from "./temporary-chats.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date();
const later = new Date(NOW.getTime() + DAY_MS);

describePostgres("temporary chats (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  /** 표를 모두 읽고 트리거를 만들 수 있는 주인 계정. 앱 계정은 둘 다 못 한다. */
  let owner: ReturnType<typeof createPool>;
  let close: () => Promise<void>;
  let me: Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  let anchorId: string;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    owner = createPool(process.env.DATABASE_MIGRATION_URL!);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
      await owner.end();
    };
    me = await provisionMessagingIdentity(system, { provider: "test", address: randomUUID() });
    const anchor = await system.message.create({
      data: { threadId: me.threadId, seq: 0, role: "bot", botId: me.botId, blocks: [] },
    });
    anchorId = anchor.id;
  });
  afterAll(() => close?.());
  beforeEach(() => system.thread.deleteMany({ where: { sideChatOfMessageId: { not: null } } }));

  /** 곁가지 하나를 열고, 대화에 딸리는 표마다 한 행씩 채운다. 모든 행에 `word`가 들어간다. */
  async function openSideChat(word: string, temporaryUntil: Date | null) {
    const { spaceId, userId, botId } = me;
    const threadId = `${word}-thread`;
    const blocks = [{ kind: "text", text: word }];
    await system.thread.create({
      data: {
        id: threadId,
        spaceId,
        userId,
        memberUserId: userId,
        sideChatOfMessageId: anchorId,
        temporaryUntil,
        historyCompactionSummary: word,
        reads: { create: { userId, spaceId } },
        prunedMessageNonces: { create: { clientNonce: word, messageId: word, seq: 0 } },
      },
    });
    await system.event.create({
      data: { spaceId, threadId, botId, seq: 0, type: "thread.message.created", payload: { word } },
    });
    const task = await system.task.create({
      data: { spaceId, botId, threadId, userId, prompt: word, status: "running" },
    });
    const run = await system.run.create({
      data: {
        spaceId,
        botId,
        threadId,
        taskId: task.id,
        userId,
        status: "running",
        trigger: "user",
        checkpoint: word,
        attempts: { create: { fence: 1, status: "running", error: word } },
      },
    });
    await system.externalEffect.create({
      data: {
        spaceId,
        runId: run.id,
        kind: "tool",
        idempotencyKey: word,
        status: "pending",
        request: { word },
      },
    });
    const message = await system.message.create({
      data: { id: `${word}-message`, threadId, seq: 1, role: "user", blocks, runId: run.id },
    });
    await system.steeringMessage.create({
      data: { messageId: message.id, runId: run.id, botId, userId },
    });
    return threadId;
  }

  /** 모든 표에서 이 낱말이 든 행 수와, 낱말이 없는 나머지 행의 지문. */
  async function everyTable(word: string) {
    const { rows: tables } = await owner.query<{ name: string }>(
      "SELECT relname AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'",
    );
    const withWord: Record<string, number> = {};
    const others: Record<string, string> = {};
    for (const { name } of tables) {
      const { rows } = await owner.query<{ found: number; rest: string }>(
        `SELECT count(*) FILTER (WHERE r.body LIKE $1)::int AS found,
          count(*) FILTER (WHERE r.body NOT LIKE $1) || ' ' ||
            md5(coalesce(string_agg(r.body, '' ORDER BY r.body) FILTER (WHERE r.body NOT LIKE $1), '')) AS rest
        FROM (SELECT t::text AS body FROM "${name}" t) r`,
        [`%${word}%`],
      );
      if (rows[0]!.found) withWord[name] = rows[0]!.found;
      others[name] = rows[0]!.rest;
    }
    return { withWord, others };
  }

  const exists = async (id: string) => Boolean(await system.thread.findUnique({ where: { id } }));

  /** 본 대화의 답 하나를 더 적고, 거기에 임시 대화를 연다. 연 요청을 다시 보낼 수 있게 함수로 준다. */
  async function newPlace() {
    const seq = await system.message.count({ where: { threadId: me.threadId } });
    const { id } = await system.message.create({
      data: { threadId: me.threadId, seq, role: "bot", botId: me.botId, blocks: [] },
    });
    const actor = { spaceId: me.spaceId, userId: me.userId };
    return () => runAsTenant(actor, () => openTemporaryChat(prisma, actor, id));
  }
  /** 말한다. `beforeCommit`을 주면 그것이 끝날 때까지 말이 저장되기 직전에 멈춰 있는다. */
  const say = (threadId: string, beforeCommit?: () => Promise<void>) =>
    system.$transaction(async (tx) => {
      const input = { threadId, role: "user" as const, authorUserId: me.userId, blocks: [] };
      await createThreadMessageInTransaction(tx, input);
      await beforeCommit?.();
    });
  /** 다른 연결이 잡은 잠금을 기다리는 연결 수. */
  async function waitingForLock() {
    const { rows } = await owner.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    return rows.length;
  }
  /** 자리마다 하나씩, 임시 대화를 이만큼 차례로 연다. */
  async function openEach(count: number) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) ids.push((await (await newPlace())()).id);
    return ids;
  }
  /** 열려 있는 임시 대화를 먼저 연 것부터. 빈 대화도 들어 있다. */
  async function openChats() {
    const chats = await system.thread.findMany({
      where: { temporaryUntil: { gt: new Date() }, temporaryClosedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    return chats.map(({ id }) => id);
  }

  it("gives requests sent again the same unused chat, and never one that ended", async () => {
    const open = await newPlace();
    const [first, ...again] = await Promise.all([open(), open(), open()]);
    expect(new Set([first!.id, ...again.map(({ id }) => id)]).size).toBe(1);
    // 다시 받은 대화도 하루를 다 쓴다.
    const soon = new Date(Date.now() + 60_000);
    await system.thread.update({ where: { id: first!.id }, data: { temporaryUntil: soon } });
    expect((await open()).id).toBe(first!.id);
    const row = await system.thread.findUniqueOrThrow({ where: { id: first!.id } });
    expect(row.memberUserId).toBe(me.userId);
    expect(row.temporaryUntil!.getTime()).toBeGreaterThan(Date.now() + DAY_MS - 60_000);

    await say(first!.id);
    const second = await open();
    expect(second.id).not.toBe(first!.id);
    // 닫은 시각만 적히고 아직 지워지지 않은 대화도 끝난 대화다.
    await system.thread.update({ where: { id: second.id }, data: { temporaryClosedAt: NOW } });
    const third = await open();
    await system.thread.update({ where: { id: third.id }, data: { temporaryUntil: NOW } });
    const fourth = await open();
    expect(new Set([first, second, third, fourth].map((chat) => chat!.id)).size).toBe(4);
  });

  it("never gives an ordinary chat or another member's", async () => {
    const you = await provisionMessagingIdentity(system, {
      provider: "test",
      address: randomUUID(),
    });
    const data = { spaceId: me.spaceId, sideChatOfMessageId: anchorId };
    const mine = { ...data, userId: me.userId, memberUserId: me.userId };
    const yours = { ...data, userId: you.userId, memberUserId: you.userId, temporaryUntil: later };
    await system.thread.createMany({ data: [mine, yours] });
    const before = await system.thread.findMany({ select: { id: true } });
    // 행 단위 보안이 먼저 막지 않게 system으로 불러, 함수 자신이 주인을 확인하는지 본다.
    const { id } = await openTemporaryChat(system, me, anchorId);
    expect(before.map((thread) => thread.id)).not.toContain(id);
  });

  it("keeps at most ten open by deleting the one unused the longest, never a used one", async () => {
    const opened = await openEach(MAX_OPEN_TEMPORARY_CHATS + 3);
    const chats = opened.slice(3);
    expect(await openChats()).toEqual(chats);
    // 먼저 연 대화라도 말이 오갔으면 두고, 방금 다시 연 빈 대화보다 오래 비어 있던 것을 지운다.
    const [longest, reopened, ...used] = [
      chats[4]!,
      chats[2]!,
      ...chats.toSpliced(4, 1).toSpliced(2, 1),
    ];
    for (const id of used) await say(id);
    const until = new Date(Date.now() + DAY_MS);
    await system.thread.update({ where: { id: reopened }, data: { temporaryUntil: until } });
    const [next] = await openEach(1);
    expect(await openChats()).toEqual([...chats.filter((id) => id !== longest), next]);

    await say(reopened);
    await say(next!);
    const open = await newPlace();
    await expect(open()).rejects.toMatchObject({ code: "TEMPORARY_CHAT_LIMIT" });
    expect(await openChats()).toEqual([...chats.filter((id) => id !== longest), next]);
    // 끝난 대화는 세지 않는다.
    await system.thread.update({ where: { id: used[0] }, data: { temporaryUntil: NOW } });
    expect(await openChats()).not.toContain((await open()).id);
  });

  it("stays at ten when several open at once", async () => {
    const [used] = await openEach(MAX_OPEN_TEMPORARY_CHATS - 1);
    await say(used!);
    const places = [await newPlace(), await newPlace(), await newPlace(), await newPlace()];
    const opened = await Promise.all(places.map((open) => open()));
    const chats = await openChats();
    expect(chats).toHaveLength(MAX_OPEN_TEMPORARY_CHATS);
    expect(chats).toEqual(expect.arrayContaining([used, ...opened.map(({ id }) => id)]));
  });

  it("keeps the chat someone is speaking in while another one opens", async () => {
    const chats = await openEach(MAX_OPEN_TEMPORARY_CHATS);
    const [speaking, ...used] = chats;
    for (const id of used) await say(id);
    const open = await newPlace();
    let opening: Promise<unknown> = Promise.resolve();
    // 말이 저장되기 직전이라 아직 빈 대화로 보인다. 열기가 이 대화를 기다리게 된 뒤에 저장한다.
    await say(speaking!, async () => {
      opening = open().catch((error: unknown) => error);
      await vi.waitFor(async () => expect(await waitingForLock()).toBe(1), { timeout: 4_000 });
    });
    expect(await opening).toMatchObject({ code: "TEMPORARY_CHAT_LIMIT" });
    expect(await openChats()).toEqual(chats);
  });

  it("says there is no such message when the main chat is cleared while it opens", async () => {
    const place = { threadId: me.threadId, seq: 9_000, role: "bot", botId: me.botId, blocks: [] };
    const { id } = await system.message.create({ data: place });
    let opening: Promise<unknown> = Promise.resolve();
    // 본 대화의 메시지를 지웠지만 아직 저장되지 않았다. 열기가 그것을 기다린다.
    await system.$transaction(async (tx) => {
      await tx.message.delete({ where: { id } });
      opening = openTemporaryChat(system, me, id).catch((error: unknown) => error);
      await vi.waitFor(async () => expect(await waitingForLock()).toBe(1), { timeout: 4_000 });
    });
    expect(await opening).toBeInstanceOf(IsolationError);
    expect(await openChats()).toEqual([]);
  });

  /** 비울 본 대화 하나와, 비울 때 누구의 화면이 임시 대화가 끝났다고 듣는지. */
  async function mainChat() {
    const identity = () =>
      provisionMessagingIdentity(system, { provider: "test", address: randomUUID() });
    const [chat, other] = [await identity(), await identity()];
    const { spaceId, threadId, botId } = chat;
    const answer = { threadId, seq: 9_100, role: "bot", botId, blocks: [] };
    const { id: answerId } = await system.message.create({ data: answer });
    const told: string[] = [];
    const realtime = {
      publish: async (topic: string, kind: string) => {
        for (const { userId } of [chat, other])
          if (topic === spaceChangesTopic(accountPreferencesChangesScope(userId)))
            told.push(`${userId === chat.userId ? "me" : "other"} ${kind}`);
      },
    } as unknown as RealtimeFanout;
    /** 이 공간에서 이 사람의 권한으로 한다. 남의 임시 대화는 보이지 않는다. */
    const as = <T>({ userId }: { userId: string }, act: () => Promise<T>) =>
      runAsTenant({ spaceId, userId }, act);
    const open = ({ userId }: { userId: string }) =>
      as({ userId }, () => openTemporaryChat(prisma, { spaceId, userId }, answerId));
    const clear = () => as(chat, () => clearThread(prisma, { spaceId, threadId, botId }, realtime));
    return { chat, other, answerId, told, open, clear };
  }

  it("tells the screens of everyone whose chat ends when the main chat is cleared", async () => {
    const { chat, other, answerId, told, open, clear } = await mainChat();
    const { spaceId } = chat;
    // 보통 곁가지도 함께 지워지지만, 끝났다고 알릴 임시 대화는 아니다.
    const plain = { spaceId, userId: chat.userId, memberUserId: chat.userId };
    await system.thread.create({ data: { ...plain, sideChatOfMessageId: answerId } });
    // 빈 대화는 다시 쓰이므로, 말을 남겨야 다음에 여는 것이 다른 대화가 된다.
    const first = await open(other);
    await say(first.id);
    const second = await open(other);
    expect(second.id).not.toBe(first.id);
    await clear();
    for (const { id } of [first, second]) expect(await exists(id)).toBe(false);
    expect(told).toEqual(["other sideChats"]);
  });

  it("tells whoever was opening one while the main chat is cleared", async () => {
    const { chat, other, answerId, told, clear } = await mainChat();
    const { userId } = other;
    let clearing: Promise<unknown> = Promise.resolve();
    // 임시 대화를 만들었지만 아직 저장되지 않았다. 비우기가 그것을 기다린다.
    await system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM messages WHERE id = ${answerId} FOR KEY SHARE`;
      const opened = { spaceId: chat.spaceId, userId, memberUserId: userId };
      const temporaryUntil = new Date(Date.now() + 60_000);
      await tx.thread.create({
        data: { ...opened, sideChatOfMessageId: answerId, temporaryUntil },
      });
      clearing = clear();
      await vi.waitFor(async () => expect(await waitingForLock()).toBe(1), { timeout: 4_000 });
    });
    await clearing;
    expect(await system.thread.count({ where: { userId, temporaryUntil: { not: null } } })).toBe(0);
    expect(told).toEqual(["other sideChats"]);
  });

  it("reopens an empty chat while the main chat is being cleared", async () => {
    const { chat, other, answerId, open, clear } = await mainChat();
    const { id } = await open(other);
    const transactions = vi.spyOn(prisma, "$transaction");
    onTestFinished(() => transactions.mockRestore());
    let clearing: Promise<unknown> = Promise.resolve();
    // 다시 여는 중이다: 메시지를 붙잡았고, 비우기가 그것을 기다리는 동안 빈 대화를 잠근다.
    await system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM messages WHERE id = ${answerId} FOR KEY SHARE`;
      clearing = clear();
      await vi.waitFor(async () => expect(await waitingForLock()).toBe(1), { timeout: 4_000 });
      const temporaryUntil = new Date(Date.now() + 60_000);
      await tx.thread.update({ where: { id }, data: { temporaryUntil } });
    });
    await clearing;
    // 여는 쪽과 비우는 쪽 하나씩이다. 잠금이 엇갈렸다면 비우기를 처음부터 다시 했다.
    expect(transactions).toHaveBeenCalledTimes(2);
    expect(await exists(id)).toBe(false);
    expect(await system.message.count({ where: { threadId: chat.threadId } })).toBe(0);
  });

  it("starts over when the database stops it for crossing another lock", async () => {
    const transaction = vi
      .spyOn(system, "$transaction")
      .mockRejectedValueOnce(Object.assign(new Error("deadlock"), { code: "P2034" }));
    onTestFinished(() => transaction.mockRestore());
    const { id } = await openTemporaryChat(system, me, anchorId);
    expect(await openChats()).toEqual([id]);
  });

  it("deletes an expired chat with everything in it and changes no other row", async () => {
    const word = `yellow-${randomUUID()}`;
    await openSideChat(`plain-${randomUUID()}`, null);
    await openSideChat(`open-${randomUUID()}`, later);
    await openSideChat(word, NOW);
    const before = await everyTable(word);
    expect(Object.keys(before.withWord).sort()).toEqual([
      "attempts",
      "events",
      "external_effects",
      "messages",
      "pruned_message_nonces",
      "runs",
      "steering_messages",
      "tasks",
      "thread_reads",
      "threads",
    ]);

    await deleteEndedTemporaryChats(prisma, undefined, NOW);

    expect(await everyTable(word)).toEqual({ withWord: {}, others: before.others });
  });

  it("deletes nothing when given the id of any other chat", async () => {
    const open = await openSideChat(`open-${randomUUID()}`, later);
    const plain = await openSideChat(`plain-${randomUUID()}`, null);
    // 임시 표시가 없으면 닫은 시각이 잘못 적혀 있어도 지우지 않는다.
    await system.thread.updateMany({
      where: { id: { in: [plain, me.threadId] } },
      data: { temporaryClosedAt: NOW },
    });
    for (const id of [open, plain, me.threadId]) {
      await deleteEndedTemporaryChat(system, id, NOW);
      expect(await exists(id)).toBe(true);
    }
    await deleteEndedTemporaryChats(prisma, undefined, NOW);
    expect(await system.thread.count({ where: { id: { in: [open, plain, me.threadId] } } })).toBe(
      3,
    );
  });

  it("lets only its owner close a temporary chat, and never an ordinary one", async () => {
    const mine = await openSideChat(`mine-${randomUUID()}`, later);
    const plain = await openSideChat(`plain-${randomUUID()}`, null);
    const actor = { spaceId: me.spaceId, userId: me.userId };
    const closeAsOwner = (threadId: string) =>
      runAsTenant(actor, () => closeTemporaryChat(prisma, actor, threadId));

    // 행 단위 보안이 먼저 막지 않게 system으로 불러, 함수 자신이 주인을 확인하는지 본다.
    for (const other of [
      { ...actor, userId: "another-member" },
      { ...actor, spaceId: "another-space" },
    ])
      await expect(closeTemporaryChat(system, other, mine)).rejects.toBeInstanceOf(IsolationError);
    for (const id of [plain, me.threadId])
      await expect(closeAsOwner(id)).rejects.toBeInstanceOf(IsolationError);
    expect(await Promise.all([mine, plain, me.threadId].map(exists))).toEqual([true, true, true]);

    await closeAsOwner(mine);
    expect(await Promise.all([mine, plain, me.threadId].map(exists))).toEqual([false, true, true]);
  });

  it("deletes the rest when one chat fails, and that one on the next pass", async () => {
    const previous = getLogger();
    const sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-api", sinks: [sink] }));
    onTestFinished(() => installLogger(previous));
    const closed = await openSideChat(`closed-${randomUUID()}`, later);
    const expired = await openSideChat(`expired-${randomUUID()}`, NOW);
    // 닫힌 대화의 지우기만 실패한다. 닫기는 이미 적혀 있으므로 다음 차례가 이어받는다.
    await owner.query(`CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    await owner.query(`CREATE TRIGGER refuse_delete BEFORE DELETE ON threads
      FOR EACH ROW WHEN (OLD.id = '${closed}') EXECUTE FUNCTION refuse_delete()`);

    // 지운 대화만 알린다: 그 사람에게, 그리고 봇의 상태가 바뀌는 그 공간에.
    const told: unknown[] = [];
    const events = {
      publishSpaceChange: async (...change: unknown[]) => void told.push(change),
      publishRosterChange: async (audience: unknown) => void told.push(audience),
    };
    const once = [
      [me.spaceId, "runs"],
      [accountPreferencesChangesScope(me.userId), "sideChats"],
      { userIds: [me.userId] },
    ];
    await closeTemporaryChat(system, me, closed);
    await deleteEndedTemporaryChats(prisma, events, NOW);
    expect(await Promise.all([closed, expired].map(exists))).toEqual([true, false]);
    expect(told).toEqual(once);

    await owner.query("DROP TRIGGER refuse_delete ON threads");
    await deleteEndedTemporaryChats(prisma, events, NOW);
    expect(await exists(closed)).toBe(false);
    expect(told).toEqual([...once, ...once]);
    await deleteEndedTemporaryChats(prisma, events, NOW);
    expect(told).toHaveLength(6);
    expect(sink.events).toHaveLength(2);
  });

  /**
   * 대화·메시지·작업·실행의 id를 적지만 대화와 함께 지워지지 않는 표. 새 표가 이 시험을 깨면 외래
   * 키를 `onDelete: Cascade`로 두거나, 임시 대화의 말이 왜 남지 않는지 확인하고 까닭을 적는다.
   */
  const KEPT_TABLES = {
    artifacts: "임시 대화는 파일을 받지 않고, 파일을 만드는 도구도 없다",
    audit_events: "도구 이름과 허용 여부, id만 적는다",
    bot_email_message_labels: "메일 도구가 없다",
    bot_email_messages: "메일 도구가 없다",
    cloud_agents: "클라우드 작업 도구가 없다",
    computer_execution_leases: "컴퓨터를 쓰지 않는다",
    dev_sandboxes: "컴퓨터를 쓰지 않는다",
    external_messages: "메신저 대화에만 생긴다",
    feedback_reports: "사람이 의견 창에 쓴 글이거나, 임시 대화에 없는 도구가 적는다",
    member_memory_revisions: "기억 저장을 assertThreadMayPersist가 막는다",
    memory_revisions: "기억 저장을 assertThreadMayPersist가 막는다",
    memory_suggestions: "기억 제안을 assertThreadMayPersist가 막는다",
    messaging_channels: "메신저 대화에만 생긴다",
    messaging_identities: "메신저 대화에만 생긴다",
    messaging_outbound: "메신저 대화에만 생긴다",
    model_credit_entries: "사용량과 요금만 적는다",
    payments: "결제 도구가 없다",
    purchases: "결제 도구가 없다",
    routines: "예약을 만드는 도구가 없다",
    usage_records: "사용량과 요금만 적는다",
  };

  it("has a reason for every table that keeps a chat's id after the chat is gone", async () => {
    const kept = await system.$queryRaw<Array<{ name: string }>>`
      WITH RECURSIVE gone AS (
        SELECT 'threads'::regclass::oid AS rel
        UNION
        SELECT c.conrelid FROM pg_constraint c JOIN gone ON c.confrelid = gone.rel
        WHERE c.contype = 'f' AND c.confdeltype = 'c'
      )
      SELECT DISTINCT t.relname::text AS name
      FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0
      WHERE t.relnamespace = 'public'::regnamespace AND t.relkind = 'r' AND NOT a.attisdropped
        AND a.attname ~* '(thread|message|run|task|effect)Ids?$'
        AND t.oid NOT IN (SELECT rel FROM gone)`;
    expect(kept.map(({ name }) => name).sort()).toEqual(Object.keys(KEPT_TABLES).sort());
  });
});
