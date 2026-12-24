import type { Actor, PendingApproval, PendingApprovals } from "@rakazo/contracts";
import {
  APPROVAL_REDO_NONCE_PREFIX,
  GROUP_MEMBER_MIN,
  PENDING_APPROVALS_MAX,
  resolveBotAvatarSet,
} from "@rakazo/contracts";
import { approvalRedoState, BACKGROUND_HELPER_TRIGGER, isApprovalAskBlock } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { safeIsSpaceOwner, visibleBotWhere } from "@rakazo/db";
import type { ApprovalCardDeps } from "./approvals-together.js";
import { forAnsweringTogether } from "./approvals-together.js";
import { toThreadMessages } from "./thread-message-pages.js";

/** How long an approval nobody answered in time stays listed. */
const EXPIRED_LISTED_MS = 7 * 24 * 60 * 60 * 1000;

const chatSelect = {
  id: true,
  sideChatOfMessageId: true,
  group: {
    select: {
      id: true,
      name: true,
      members: { where: { bot: { archivedAt: null } }, select: { botId: true } },
    },
  },
  externalConversation: { select: { id: true, displayName: true } },
} satisfies Prisma.ThreadSelect;

const runSelect = {
  id: true,
  trigger: true,
  bot: { select: { id: true, name: true, color: true, avatarSet: true } },
  thread: { select: chatSelect },
  sourceMessage: { select: { thread: { select: chatSelect } } },
} satisfies Prisma.RunSelect;
type CardRun = Prisma.RunGetPayload<{ select: typeof runSelect }>;

/** A background helper works in a thread of its own; its card is in the chat that started it. */
function cardChat(run: CardRun) {
  return run.trigger === BACKGROUND_HELPER_TRIGGER ? run.sourceMessage?.thread : run.thread;
}

/**
 * The one-to-one chats this member can open: `resolveThreadTarget` finds the same ones.
 * 임시 대화는 뺀다. 그 카드는 그 대화 안에서만 보이고 답한다.
 */
function openBotChatWhere(userId: string): Prisma.ThreadWhereInput {
  const main: Prisma.ThreadWhereInput = {
    OR: [
      { bot: { conversationMode: { not: "private" } } },
      { memberUserId: userId, memberBot: { conversationMode: "private" } },
    ],
  };
  const side = { memberUserId: userId, temporaryUntil: null, sideChatOfMessage: { thread: main } };
  return { OR: [main, side] };
}

/**
 * The approvals this member owes an answer in this Space, and those that expired unanswered and
 * can still be asked for again. Only the member a run works for can answer it, so nobody else's
 * are listed, nor any in a chat the member cannot open.
 */
export async function listPendingApprovals(
  deps: ApprovalCardDeps,
  actor: Actor,
): Promise<PendingApprovals> {
  const { prisma } = deps;
  const { spaceId, userId } = actor;
  const since = new Date(Date.now() - EXPIRED_LISTED_MS);
  const bot = {
    archivedAt: null,
    AND: [visibleBotWhere(userId, await safeIsSpaceOwner(prisma, actor))],
  };
  const chat = { OR: [openBotChatWhere(userId), { group: { archivedAt: null } }] };
  const answerable = { OR: [chat, { externalConversation: { userId } }] };
  // A run stops at one card. Calls made alongside it are requests too, without a card yet.
  const waits: Prisma.RunWhereInput = {
    spaceId,
    userId,
    status: "waiting_input",
    bot,
    // Waiting for a secret's value is not waiting for a yes.
    effects: { some: { status: "intended", kind: { not: "request_secret" } } },
    OR: [
      { thread: answerable },
      { trigger: BACKGROUND_HELPER_TRIGGER, sourceMessage: { thread: answerable } },
    ],
  };
  const redos = await prisma.run.findMany({
    where: {
      spaceId,
      userId,
      createdAt: { gte: since },
      clientNonce: { startsWith: APPROVAL_REDO_NONCE_PREFIX },
    },
    select: { clientNonce: true },
  });
  // Only a request whose card was shown expires, so each of these had one.
  const missed: Prisma.ExternalEffectWhereInput = {
    id: { notIn: redos.map((redo) => redo.clientNonce!.slice(APPROVAL_REDO_NONCE_PREFIX.length)) },
    spaceId,
    status: "denied",
    result: { path: ["expired"], equals: true },
    updatedAt: { gte: since },
    // A linked team chat has no "Do it again".
    run: { userId, bot, thread: chat },
  };
  const take = PENDING_APPROVALS_MAX + 1;
  const longestWait: Prisma.RunFindManyArgs["orderBy"] = [{ updatedAt: "asc" }, { id: "asc" }];
  const [waiting, expired] = await Promise.all([
    prisma.run.findMany({ where: waits, orderBy: longestWait, take, select: runSelect }),
    prisma.externalEffect.findMany({
      where: missed,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take,
      select: { id: true, run: { select: runSelect } },
    }),
  ]);
  const listed = waiting.slice(0, PENDING_APPROVALS_MAX);
  // Not a skip: a wait answered since the first read would move another one past it.
  const further =
    waiting.length < take
      ? []
      : await prisma.run.findMany({
          where: { ...waits, id: { notIn: listed.map((run) => run.id) } },
          select: { id: true },
        });
  return {
    waiting: {
      cards: await forAnsweringTogether(
        deps,
        await loadCards(
          prisma,
          listed.map((run) => ({ run })),
        ),
      ),
      more: further.length,
      moreRunIds: further.map((run) => run.id),
    },
    expired: {
      cards: await loadCards(prisma, expired.slice(0, PENDING_APPROVALS_MAX), userId),
      more:
        expired.length < take
          ? 0
          : (await prisma.externalEffect.count({ where: missed })) - PENDING_APPROVALS_MAX,
    },
  };
}

/**
 * The card each run waits on, or with `redoFor`, the card of each expired request (`id`) that
 * person can still ask for again.
 */
async function loadCards(
  prisma: PrismaClient,
  found: { id?: string; run: CardRun }[],
  redoFor?: string,
): Promise<PendingApproval[]> {
  if (!found.length) return [];
  const messages = await prisma.message.findMany({
    where: { role: "bot", runId: { in: found.map(({ run }) => run.id) } },
    orderBy: { seq: "asc" },
  });
  const cards = new Map<string, PendingApproval["message"]>();
  for (const message of await toThreadMessages(prisma, messages)) {
    for (const block of message.blocks) {
      if (block.kind !== "ask" || !block.approvalEffectId || !isApprovalAskBlock(block)) continue;
      const card = { ...message, blocks: [block] };
      if (redoFor) {
        if (approvalRedoState(block, redoFor) === "offered")
          cards.set(block.approvalEffectId, card);
      } else if (block.status !== "answered") cards.set(message.runId!, card);
    }
  }
  return found.flatMap(({ id, run }) => {
    const message = cards.get(id ?? run.id);
    const chat = pendingApprovalChat(run, Boolean(redoFor));
    const bot = { ...run.bot, avatarSet: resolveBotAvatarSet(run.bot.avatarSet) };
    return message && chat ? [{ bot, chat, message }] : [];
  });
}

function pendingApprovalChat(run: CardRun, redo: boolean): PendingApproval["chat"] | undefined {
  const chat = cardChat(run);
  if (!chat) return undefined;
  const { group, externalConversation: external } = chat;
  if (external)
    return { kind: "external", externalConversationId: external.id, name: external.displayName };
  if (group) {
    // Too few bots left closes a group, and a bot that left it cannot start a run there.
    const member = group.members.some(({ botId }) => botId === run.bot.id);
    if (group.members.length < GROUP_MEMBER_MIN || (redo && !member)) return undefined;
    return { kind: "group", groupId: group.id, name: group.name };
  }
  return { kind: "bot", ...(chat.sideChatOfMessageId ? { sideThreadId: chat.id } : {}) };
}
