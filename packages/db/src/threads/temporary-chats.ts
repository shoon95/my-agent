import { bestEffort } from "@rakazo/logging";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { withTransactionRetry } from "../database/transaction-retry.js";

/**
 * 임시 대화인지. 표시는 대화를 열 때 정하고 바꾸지 않는다. 임시 대화의 내용은 그 대화를 지울 때
 * 함께 지워지는 곳에만 적는다: 기억, 알림, 로그, 기록 파일에는 적지 않는다.
 */
export function isTemporaryChat(
  thread: { temporaryUntil: Date | null } | null | undefined,
): boolean {
  return Boolean(thread?.temporaryUntil);
}

/** 임시 대화에서 나온 말을 대화 밖에 저장하려 했다. */
export class TemporaryChatError extends Error {
  constructor() {
    super("A temporary chat keeps nothing outside itself.");
    this.name = "TemporaryChatError";
  }
}

/**
 * 이 대화에서 나온 말을 대화 밖에 저장해도 되는지 저장 직전에 확인한다. 이미 지운 대화는
 * 임시였는지 알 수 없으므로 막는다.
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

/** 끝난 임시 대화를 모두 지운다. 하나가 실패해도 나머지를 지우고, 실패한 것은 다음 차례에 다시 한다. */
export async function deleteEndedTemporaryChats(
  prisma: PrismaClient,
  now = new Date(),
): Promise<void> {
  await runAsSystem("delete ended temporary chats", async () => {
    const ended = await prisma.thread.findMany({
      where: endedTemporaryChatWhere(now),
      select: { id: true },
    });
    for (const { id } of ended) {
      await bestEffort(
        `delete ended temporary chat ${id}`,
        deleteEndedTemporaryChat(prisma, id, now),
      );
    }
  });
}
