import type { SaveSend } from "../query/query";
import { refreshRpcQueries } from "../query/query";

/** The chat a card is in: a side chat is not the bot's own. */
export type CardChat = { botId: string; sideThreadId?: string } | { groupId: string };

/** Where an approval card is answered: the chat it is in. */
export type ApprovalTarget = CardChat | { externalConversationId: string };

/**
 * Sends the answer to a card, which a linked team chat takes on its own route. Taken, the card no
 * longer waits; refused, it changed elsewhere. Either way the list of approvals is out of date.
 */
export async function answerApproval(
  send: SaveSend,
  target: ApprovalTarget,
  answer: { runId: string; messageId: string; answer: string; approvalEffectId?: string },
) {
  try {
    return await ("externalConversationId" in target
      ? send("externalConversations/answer", { ...target, ...answer })
      : send("threads/answer", { ...target, ...answer }));
  } finally {
    void refreshRpcQueries("runs/approvals");
  }
}
