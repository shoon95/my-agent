import type { SaveSend } from "../query/query";

/** Where an approval card is answered: the chat it is in. */
export type ApprovalTarget =
  | { botId: string; sideThreadId?: string }
  | { groupId: string }
  | { externalConversationId: string };

/** Sends the answer to a card, which a linked team chat takes on its own route. */
export function answerApproval(
  send: SaveSend,
  target: ApprovalTarget,
  answer: { runId: string; messageId: string; answer: string; approvalEffectId?: string },
) {
  return "externalConversationId" in target
    ? send("externalConversations/answer", { ...target, ...answer })
    : send("threads/answer", { ...target, ...answer });
}
