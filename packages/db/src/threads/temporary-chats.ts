import type { Prisma } from "../database/client.js";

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
