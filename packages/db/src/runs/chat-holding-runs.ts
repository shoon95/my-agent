import { APPROVAL_REDO_NONCE_PREFIX } from "@rakazo/contracts";
import type { Prisma } from "../database/client.js";

/**
 * A routine that runs alongside its chat is its own run: it never makes a message, a follow-up
 * turn or a routine that runs in the chat wait for it. Every other active run does.
 */
export const HOLDS_CHAT: Prisma.RunWhereInput = {
  NOT: { trigger: "routine", routine: { is: { inChat: false } } },
};

/** The same rule for a run already read with its routine's `inChat`. */
export function runHoldsChat(run: {
  trigger: string | null;
  routine?: { inChat: boolean } | null;
}): boolean {
  return !(run.trigger === "routine" && run.routine && !run.routine.inChat);
}

/**
 * The trigger a new message goes by when it looks for a turn to join. A run that asks for an
 * expired approval again works within a webhook's limits, so like a webhook's own turn it takes
 * nobody's next message or scheduled task. Its source message says so, for a retry of it too.
 */
export function chatTurnTrigger(run: {
  trigger: string;
  sourceMessage: { clientNonce: string | null } | null;
}): string {
  return run.sourceMessage?.clientNonce?.startsWith(APPROVAL_REDO_NONCE_PREFIX)
    ? "webhook"
    : run.trigger;
}
