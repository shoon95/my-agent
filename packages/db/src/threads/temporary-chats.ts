import { MAX_OPEN_TEMPORARY_CHATS } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "../database/transaction-retry.js";
import { accountPreferencesChangesScope } from "../spaces/space-changes.js";
import type { ThreadEvents } from "./events.js";

/**
 * 임시 대화인지. 표시는 대화를 열 때 정하고 바꾸지 않는다. 임시 대화의 내용은 그 대화를 지울 때
 * 함께 지워지는 곳에만 적는다: 기억, 알림, 로그, 기록 파일에는 적지 않는다.
 */
export function isTemporaryChat(
  thread: { temporaryUntil: Date | null } | null | undefined,
): boolean {
  return Boolean(thread?.temporaryUntil);
}

/** 임시 대화는 이만큼 지나면 저절로 지워진다. */
const TEMPORARY_CHAT_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** 임시 대화에서 나온 말을 대화 밖에 저장하거나 밖으로 보내려 했다. */
export class TemporaryChatError extends ClientError {
  constructor() {
    super("CONFLICT", "A temporary chat keeps nothing outside itself.", "TEMPORARY_CHAT");
    this.name = "TemporaryChatError";
  }
}

/**
 * 이 대화에서 나온 말을 대화 밖에 저장하거나 다른 회사로 보내도 되는지 그 직전에 확인한다. 이미
 * 지운 대화는 임시였는지 알 수 없으므로 막는다.
 */
export async function assertThreadMayPersist(
  db: Pick<Prisma.TransactionClient, "thread">,
  threadId: string,
): Promise<void> {
  const thread = await db.thread.findUnique({
    where: { id: threadId },
    select: { temporaryUntil: true },
  });
  if (!thread || isTemporaryChat(thread)) throw new TemporaryChatError();
}

/** 이 사람이 이 공간에 열어 둔 임시 대화. 상한은 이것을 세므로, 끝낼 대화도 이것에서 고르게 한다. */
export function openTemporaryChatWhere(actor: { spaceId: string; userId: string }, now: Date) {
  return {
    spaceId: actor.spaceId,
    memberUserId: actor.userId,
    temporaryUntil: { gt: now },
    temporaryClosedAt: null,
  } satisfies Prisma.ThreadWhereInput;
}

/**
 * 곁가지를 열기 앞서 본 대화와 메시지를 붙잡는다. 비우기는 본 대화부터 잠그므로, 여는 중인 곁가지는
 * 다 열릴 때까지 기다렸다가 함께 지우고 비우는 동안에는 새로 열리지 않는다.
 */
export async function holdSideChatAnchor(
  tx: Prisma.TransactionClient,
  messageId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM threads
    WHERE id = (SELECT "threadId" FROM messages WHERE id = ${messageId}) FOR SHARE`;
  const anchor = await tx.$queryRaw<unknown[]>`
    SELECT id FROM messages WHERE id = ${messageId} FOR KEY SHARE`;
  if (!anchor.length) throw new IsolationError();
}

/**
 * 임시 대화를 연다. 표시를 대화를 만드는 문장에서 적으므로 표시 없는 대화가 생기는 틈이 없다.
 * id는 늘 새로 짓는다: 앱이 보낸 번호로 지으면, 끝나서 지운 대화가 늦게 온 같은 요청에 되살아난다.
 * 답을 받지 못해 다시 온 요청에는 같은 자리에 열어 둔 빈 대화를 준다. 상한이 차면 가장 오래 비어
 * 있던 대화를 지우고 연다: 쓰지도 못한 대화 때문에 새로 열지 못하는 일이 없어야 한다.
 */
export async function openTemporaryChat(
  prisma: PrismaClient,
  actor: { spaceId: string; userId: string },
  sideChatOfMessageId: string,
): Promise<{ id: string; temporaryUntil: Date }> {
  const { spaceId, userId } = actor;
  const openOnce = async (tx: Prisma.TransactionClient) => {
    // 함께 온 요청이 같은 빈 대화를 보고, 상한을 넘지 않게 한다.
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`temporary-chats:${spaceId}:${userId}`}, 0))::text AS "lock"`;
    await holdSideChatAnchor(tx, sideChatOfMessageId);
    const now = new Date();
    const temporaryUntil = new Date(now.getTime() + TEMPORARY_CHAT_LIFETIME_MS);
    const open = openTemporaryChatWhere(actor, now);
    // 말을 적을 때마다 이 수가 늘고 줄지 않는다. 대화 자신의 칸이라, 누가 말을 적는 중이면 고치는
    // 문장이 그것을 기다렸다가 다시 본다.
    const unused = { ...open, nextMessageSeq: 0 };
    const [again] = await tx.thread.updateManyAndReturn({
      where: { ...unused, sideChatOfMessageId },
      data: { temporaryUntil },
      select: { id: true },
    });
    if (again) return { id: again.id, temporaryUntil };
    if (
      (await tx.thread.count({ where: open })) >= MAX_OPEN_TEMPORARY_CHATS &&
      !(await deleteLongestUnused(tx, unused, now))
    )
      throw new ClientError(
        "CONFLICT",
        `Only ${MAX_OPEN_TEMPORARY_CHATS} temporary chats can be open at once. End one first.`,
        "TEMPORARY_CHAT_LIMIT",
      );
    const { id } = await tx.thread.create({
      data: { spaceId, userId, memberUserId: userId, sideChatOfMessageId, temporaryUntil },
      select: { id: true },
    });
    return { id, temporaryUntil };
  };
  return withTransactionRetry(() => prisma.$transaction(openOnce, THREAD_LOCK_TRANSACTION_OPTIONS));
}

/** 가장 오래 비어 있던 대화를 닫고 지운다. 닫는 문장이 아직 비어 있는지 다시 보므로, 그새 말한 대화는 남는다. */
async function deleteLongestUnused(
  tx: Prisma.TransactionClient,
  unused: Prisma.ThreadWhereInput,
  now: Date,
): Promise<boolean> {
  const chats = await tx.thread.findMany({
    where: unused,
    orderBy: { temporaryUntil: "asc" },
    select: { id: true },
  });
  for (const { id } of chats) {
    const { count } = await tx.thread.updateMany({
      where: { ...unused, id },
      data: { temporaryClosedAt: now },
    });
    if (!count) continue;
    // 잠금이 엇갈리면 여는 일을 처음부터 다시 해야 하므로, 지우기만 다시 하는 함수를 쓰지 않는다.
    await tx.thread.deleteMany({ where: { id, ...endedTemporaryChatWhere(now) } });
    return true;
  }
  return false;
}

/**
 * 끝난 임시 대화: 사람이 닫았거나 지울 시각이 지났다. 지울 대화와 보여 주지 않을 대화를 이 조건
 * 하나로 정하므로, 아직 지우지 못한 대화도 없는 대화로 보인다. 보통 대화는 `temporaryUntil`이
 * 비어 있어 걸리지 않는다.
 */
export function endedTemporaryChatWhere(now = new Date()) {
  return {
    temporaryUntil: { not: null },
    OR: [{ temporaryUntil: { lte: now } }, { temporaryClosedAt: { not: null } }],
  } satisfies Prisma.ThreadWhereInput;
}

/**
 * 끝난 임시 대화 하나를 지운다. 조건을 지우는 문장 안에 두어, 다른 대화의 id가 잘못 들어와도
 * 0행이다. 메시지, 이벤트, 작업, 실행은 외래 키로 함께 지워지고, 답하던 실행은 행이 사라진 것을
 * 알고 멈춘다.
 */
export async function deleteEndedTemporaryChat(prisma: PrismaClient, id: string, now: Date) {
  await withTransactionRetry(() =>
    prisma.thread.deleteMany({ where: { id, ...endedTemporaryChatWhere(now) } }),
  );
}

/**
 * 사람이 자기 임시 대화를 끝낸다. 닫은 시각을 먼저 적으므로 바로 지우지 못해도 대화는 더 보이지
 * 않고, 정리(`deleteEndedTemporaryChats`)가 마저 지운다.
 */
export async function closeTemporaryChat(
  prisma: PrismaClient,
  actor: { spaceId: string; userId: string },
  threadId: string,
): Promise<void> {
  const now = new Date();
  const { count } = await prisma.thread.updateMany({
    where: {
      id: threadId,
      spaceId: actor.spaceId,
      memberUserId: actor.userId,
      temporaryUntil: { not: null },
      temporaryClosedAt: null,
    },
    data: { temporaryClosedAt: now },
  });
  if (!count) throw new IsolationError();
  await bestEffort(
    `delete closed temporary chat ${threadId}`,
    deleteEndedTemporaryChat(prisma, threadId, now),
  );
}

/**
 * 본 대화를 비우면 함께 지워질 임시 대화의 주인. 남이 연 것은 비우는 사람에게 보이지 않으므로
 * 시스템으로 부른다. 부르는 쪽이 본 대화를 잠그고 있어 지울 때까지 늘지 않는다.
 */
export async function endingTemporaryChatOwners(
  tx: Prisma.TransactionClient,
  threadId: string,
): Promise<string[]> {
  const ending = await tx.thread.findMany({
    where: { sideChatOfMessage: { threadId }, temporaryUntil: { not: null } },
    select: { userId: true },
    distinct: ["userId"],
  });
  return ending.map(({ userId }) => userId);
}

/**
 * 임시 대화를 여닫거나 지운 것을 알린다. 그 사람의 화면만 목록과 봇 상태를 다시 읽는다: 답을
 * 기다리던 대화가 없어지면 봇이 더는 기다리지 않는다.
 */
export async function temporaryChatsChanged(
  events: Pick<ThreadEvents, "publishSpaceChange" | "publishRosterChange"> | undefined,
  userId: string,
): Promise<void> {
  await events?.publishSpaceChange?.(accountPreferencesChangesScope(userId), "sideChats");
  await events?.publishRosterChange?.({ userIds: [userId] });
}

/**
 * 끝난 임시 대화를 모두 지운다. 하나가 실패해도 나머지를 지우고, 실패한 것은 다음 차례에 다시 한다.
 * 지운 것은 사람이 끝낸 때와 똑같이 알린다.
 */
export async function deleteEndedTemporaryChats(
  prisma: PrismaClient,
  events: Pick<ThreadEvents, "publishSpaceChange" | "publishRosterChange"> | undefined,
  now = new Date(),
): Promise<void> {
  await runAsSystem("delete ended temporary chats", async () => {
    const ended = await prisma.thread.findMany({
      where: endedTemporaryChatWhere(now),
      select: { id: true, spaceId: true, userId: true },
    });
    for (const { id, spaceId, userId } of ended) {
      await bestEffort(
        `delete ended temporary chat ${id}`,
        deleteEndedTemporaryChat(prisma, id, now).then(async () => {
          await events?.publishSpaceChange?.(spaceId, "runs");
          await temporaryChatsChanged(events, userId);
        }),
      );
    }
  });
}
