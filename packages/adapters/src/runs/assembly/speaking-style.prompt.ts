import { StoredSpeakingStyleSchema } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, isBackgroundRunTrigger } from "@rakazo/core";

const WORDING = {
  polite:
    "politely. In Korean, end sentences in 해요체 (존댓말), never in 반말. In another language with a polite form, use that form.",
  casual:
    "casually, like a close friend. In Korean, use 반말, never 존댓말. In another language with a familiar form, use that form.",
  brief:
    "briefly: short sentences, without greetings, filler or repeating the question. Keep the politeness you would use anyway.",
} as const;

/** How the bot words what it says to its user. Nothing for the default, so that prompt stays as it was. */
export function speakingStyleInstruction(stored: string | null | undefined): string | undefined {
  const style = StoredSpeakingStyleSchema.parse(stored);
  if (style === "default") return undefined;
  return `When you talk to the user, speak ${WORDING[style]} Do so from now on, even if your earlier replies sound different. Only the wording changes: give the same facts, numbers, warnings and questions, and act and ask for approval exactly as you otherwise would. Never use this style in emails, drafts, documents, code, approval requests or messages to other people or bots. If your instructions or the user ask for another way of speaking, that wins.`;
}

/** Another bot reads a helper's reply or an answer to its message, and other people a channel. */
export function runSpeaksToUser(
  trigger: string,
  chat: {
    nonOwnerChatRun: boolean;
    conversationThread: { externalConversationId: string | null };
  },
): boolean {
  return (
    trigger !== "bot_message" &&
    trigger !== BACKGROUND_HELPER_TRIGGER &&
    !isBackgroundRunTrigger(trigger) &&
    !chat.nonOwnerChatRun &&
    !chat.conversationThread.externalConversationId
  );
}
