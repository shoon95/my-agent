import { randomUUID } from "node:crypto";
import { createLogger, createTestSink, getLogger, installLogger } from "@rakazo/logging";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb, createPool } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import {
  closeTemporaryChat,
  deleteEndedTemporaryChat,
  deleteEndedTemporaryChats,
} from "./temporary-chats.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date();
const later = new Date(NOW.getTime() + DAY_MS);

describePostgres("deleting temporary chats (PostgreSQL)", () => {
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

    await deleteEndedTemporaryChats(prisma, NOW);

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
    await deleteEndedTemporaryChats(prisma, NOW);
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

    await closeTemporaryChat(system, me, closed);
    await deleteEndedTemporaryChats(prisma, NOW);
    expect(await Promise.all([closed, expired].map(exists))).toEqual([true, false]);

    await owner.query("DROP TRIGGER refuse_delete ON threads");
    await deleteEndedTemporaryChats(prisma, NOW);
    expect(await exists(closed)).toBe(false);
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
