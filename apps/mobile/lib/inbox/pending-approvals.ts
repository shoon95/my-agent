import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { PendingApproval, RpcOutput } from "@rakazo/contracts";
import type { Href } from "expo-router";
import { useState } from "react";
import { rpc } from "../api/api";
import type { ApprovalTarget } from "../cards/answer-approval";
import { answerApproval } from "../cards/answer-approval";
import { hapticSuccess } from "../native/haptics";
import { queryClient, rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

/** The approvals waiting for this person across the Space's chats, and the ones they missed. */
export function usePendingApprovals(enabled = true) {
  return useScreenQuery(rpcQuery("runs/approvals"), { enabled });
}

/** How many wait for an answer: 0 when only missed ones are left, undefined when none are. */
export function pendingApprovalCount(
  lists: RpcOutput<"runs/approvals"> | undefined,
): number | undefined {
  if (!lists) return undefined;
  const count = lists.waiting.cards.length + lists.waiting.more;
  return count || lists.expired.cards.length ? count : undefined;
}

/** The card in its own chat. The app has no screen for a linked team chat. */
export function pendingApprovalHref({ bot, chat, message }: PendingApproval): Href | undefined {
  const messageId = message.id;
  if (chat.kind === "external") return undefined;
  if (chat.kind === "group") {
    const { groupId, name } = chat;
    return { pathname: "/group-thread", params: { groupId, name, messageId } };
  }
  const side = chat.sideThreadId ? { sideThreadId: chat.sideThreadId } : {};
  return { pathname: "/thread", params: { botId: bot.id, name: bot.name, messageId, ...side } };
}

export function pendingApprovalTarget({ bot, chat }: PendingApproval): ApprovalTarget {
  if (chat.kind === "external") return { externalConversationId: chat.externalConversationId };
  if (chat.kind === "group") return { groupId: chat.groupId };
  return { botId: bot.id, sideThreadId: chat.sideThreadId };
}

/** Answers a card in its own chat; it leaves the list once the server takes the answer. */
export async function answerPendingApproval(item: PendingApproval, answer: string): Promise<void> {
  const { id: messageId, runId, blocks } = item.message;
  const [card] = blocks;
  if (!runId || card?.kind !== "ask") return;
  const { approvalEffectId } = card;
  const input = { runId, messageId, approvalEffectId, answer };
  await answerApproval(rpc, pendingApprovalTarget(item), input);
  hapticSuccess();
  dropWaitingApprovals([messageId]);
}

/** Takes answered cards off the list, without waiting for it to be read again. */
export function dropWaitingApprovals(messageIds: string[]): void {
  queryClient.setQueryData(rpcQuery("runs/approvals").queryKey, (lists) => {
    if (!lists) return lists;
    const cards = lists.waiting.cards.filter(({ message }) => !messageIds.includes(message.id));
    return { ...lists, waiting: { ...lists.waiting, cards } };
  });
}

/** Longer than a second tap takes to follow the first. */
const SETTLE_MS = 800;

/**
 * Whether the cards have just moved, from the very render that moves them: a tap meant for a card
 * that left must not answer the one that took its place. `order` names the cards from the top.
 */
export function useCardsMoved(order: string): boolean {
  const [shown, setShown] = useState({ order, moved: false });
  // Cards added below the others move none of them.
  if (shown.order !== order)
    setShown({ order, moved: shown.moved || !order.startsWith(shown.order) });
  useTimeout(() => setShown({ order, moved: false }), shown.moved ? SETTLE_MS : null, order);
  return shown.moved;
}
