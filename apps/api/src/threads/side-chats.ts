import { createHash } from "node:crypto";
import type { Actor, TemporaryChatRefusal } from "@rakazo/contracts";
import { ClientError, TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  canViewBotRecord,
  endedTemporaryChatWhere,
  holdSideChatAnchor,
  IsolationError,
  isPrivateBot,
  openTemporaryChat,
  openTemporaryChatWhere,
  safeIsSpaceOwner,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import type { RouterDeps } from "../router.js";
import { canReadThreadBlocks } from "./thread-message-pages.js";
import { resolveThreadTarget } from "./thread-target.js";

type SideChatDeps = Pick<RouterDeps, "prisma" | "temporaryChatRefusal">;
type AnchorInput = { botId: string; messageId: string };

/** 이 사람이 봇의 본 대화에 달아 둔 곁가지. 임시 대화는 달라고 한 앱에만, 말은 빼고 준다. */
export async function listSideChats(
  prisma: PrismaClient,
  actor: Actor,
  input: { botId: string; temporary?: true },
) {
  const { threadId } = await resolveThreadTarget(prisma, actor, input);
  const chats = await prisma.thread.findMany({
    where: {
      memberUserId: actor.userId,
      sideChatOfMessage: { threadId },
      ...(input.temporary ? { NOT: endedTemporaryChatWhere() } : { temporaryUntil: null }),
    },
    select: {
      id: true,
      sideChatOfMessageId: true,
      temporaryUntil: true,
      messages: {
        where: { role: "user" },
        orderBy: { seq: "asc" },
        take: 1,
        select: { id: true, blocks: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  return chats.flatMap(({ id, sideChatOfMessageId, temporaryUntil, messages: [first] }) => {
    if (!sideChatOfMessageId) return [];
    const chat = { id, messageId: sideChatOfMessageId };
    if (temporaryUntil)
      return [{ ...chat, question: "", temporaryUntil: temporaryUntil.toISOString() }];
    if (!first) return [];
    const question = storedMessageBlocks(first).find((block) => block.kind === "text")?.text ?? "";
    return [{ ...chat, question }];
  });
}

/** 곁가지를 달 본 대화의 메시지. 이 사람이 읽을 수 있는 것이어야 한다. */
async function sideChatAnchor(prisma: PrismaClient, actor: Actor, input: AnchorInput) {
  const { threadId } = await resolveThreadTarget(prisma, actor, { botId: input.botId });
  const anchor = await prisma.message.findFirst({
    where: { id: input.messageId, threadId },
    select: { id: true, blocks: true },
  });
  if (!anchor || !canReadThreadBlocks(anchor.blocks, actor.userId)) throw new IsolationError();
  return { threadId, messageId: anchor.id };
}

export async function startSideChat(
  prisma: PrismaClient,
  actor: Actor,
  input: AnchorInput & { clientNonce?: string },
) {
  const { threadId, messageId } = await sideChatAnchor(prisma, actor, input);
  const data = {
    spaceId: actor.spaceId,
    userId: actor.userId,
    memberUserId: actor.userId,
    sideChatOfMessageId: messageId,
  };
  // A retry must reach the same thread for the send receipt to deduplicate it.
  const id =
    input.clientNonce &&
    createHash("sha256")
      .update(JSON.stringify([threadId, actor.userId, input.clientNonce]))
      .digest("hex");
  return prisma.$transaction(async (tx) => {
    await holdSideChatAnchor(tx, messageId);
    const select = { id: true };
    if (!id) return tx.thread.create({ data, select });
    return tx.thread.upsert({ where: { id }, create: { id, ...data }, update: {}, select });
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}

/** 이 봇의 모델로 임시 대화를 열 수 없는 까닭. 앱은 코드를 자기 말로 보이고, 글은 옛 방식의 오류다. */
async function modelRefusal(deps: SideChatDeps, actor: Actor, botId: string) {
  const { userId, spaceId } = actor;
  const message = await deps.temporaryChatRefusal({ userId, spaceId, botId });
  if (!message) return null;
  const code: TemporaryChatRefusal =
    message === TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR
      ? "TEMPORARY_CHAT_SETUP_TOKEN"
      : "TEMPORARY_CHAT_MODEL";
  return { code, message };
}

/** 단추를 보이기 전에 열 수 있는지 묻는다. */
export async function temporaryChatSupport(
  deps: SideChatDeps,
  actor: Actor,
  input: { botId: string },
) {
  await resolveThreadTarget(deps.prisma, actor, input);
  return { refusal: (await modelRefusal(deps, actor, input.botId))?.code ?? null };
}

export async function startTemporaryChat(deps: SideChatDeps, actor: Actor, input: AnchorInput) {
  const { messageId } = await sideChatAnchor(deps.prisma, actor, input);
  const refusal = await modelRefusal(deps, actor, input.botId);
  if (refusal) throw new ClientError("CONFLICT", refusal.message, refusal.code);
  const { id, temporaryUntil } = await openTemporaryChat(deps.prisma, actor, messageId);
  return { id, temporaryUntil: temporaryUntil.toISOString() };
}

/** 상한이 찼을 때 끝낼 것을 고를 임시 대화. 말은 읽지 않는다. */
export async function listTemporaryChats(prisma: PrismaClient, actor: Actor) {
  const { userId } = actor;
  const bot = {
    select: {
      id: true,
      name: true,
      userId: true,
      access: true,
      conversationMode: true,
      archivedAt: true,
      members: { where: { userId } },
    },
  };
  const [spaceOwner, chats] = await Promise.all([
    safeIsSpaceOwner(prisma, actor),
    prisma.thread.findMany({
      where: openTemporaryChatWhere(actor, new Date()),
      select: {
        id: true,
        temporaryUntil: true,
        sideChatOfMessageId: true,
        sideChatOfMessage: { select: { thread: { select: { bot, memberBot: bot } } } },
      },
      orderBy: { temporaryUntil: "asc" },
    }),
  ]);
  return chats.map(({ id, temporaryUntil, sideChatOfMessageId, sideChatOfMessage }) => {
    const main = sideChatOfMessage!.thread;
    const owner = main.bot ?? main.memberBot;
    const shown = owner && canViewBotRecord(owner, userId, spaceOwner);
    // 대화 방식을 바꾼 봇은 다른 본 대화를 쓰므로, 앞 대화에 매단 것은 열리지 않는다.
    const opens = shown && isPrivateBot(owner) === Boolean(main.memberBot);
    return {
      id,
      botId: opens ? owner.id : null,
      messageId: opens ? sideChatOfMessageId : null,
      botName: shown ? owner.name : "",
      botArchived: opens && owner.archivedAt ? true : undefined,
      temporaryUntil: temporaryUntil!.toISOString(),
    };
  });
}
