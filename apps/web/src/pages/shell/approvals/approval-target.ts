import { t } from "@lingui/core/macro";
import type { PendingApproval } from "@rakazo/contracts";
import { externalConversationAsksPath } from "@rakazo/contracts";

type Target =
  | { botId: string; sideThreadId?: string }
  | { groupId: string }
  | { externalConversationId: string };

/** What the list and the way to it are called. */
export const approvalsTitle = () => t`Approvals`;

/** Where a card is answered. */
export function approvalTarget({ bot, chat }: PendingApproval): Target {
  if (chat.kind === "external") return { externalConversationId: chat.externalConversationId };
  if (chat.kind === "group") return { groupId: chat.groupId };
  return { botId: bot.id, sideThreadId: chat.sideThreadId };
}

/** The card in its own chat, or the chat its side chat opens beside. */
export function approvalPath({ bot, chat, message }: PendingApproval, spaceId: string): string {
  if (chat.kind === "external")
    return externalConversationAsksPath(chat.externalConversationId, spaceId);
  const at = `?m=${encodeURIComponent(message.id)}`;
  if (chat.kind === "group") return `/app/g/${chat.groupId}${at}`;
  return `/app/${bot.id}${chat.sideThreadId ? "" : at}`;
}
