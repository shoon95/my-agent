import type { Prisma } from "../database/client.js";

/**
 * 앱을 한국어로 쓰는 사람인지. 봇의 말이 아니라 서버가 대화에 직접 남기는 글은 앱이 번역하지
 * 않으므로, 쓸 때 이 답으로 말을 고른다. 언어를 아직 모르면 영어다.
 */
export async function readsKorean(
  client: Pick<Prisma.TransactionClient, "user">,
  userId: string,
): Promise<boolean> {
  const user = await client.user.findUnique({ where: { id: userId }, select: { locale: true } });
  return user?.locale?.startsWith("ko") ?? false;
}
