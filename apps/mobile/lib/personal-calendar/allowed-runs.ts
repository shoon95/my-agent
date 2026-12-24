import type { NativeCalendarRequest, PendingApproval } from "@rakazo/contracts";
import { isCalendarOperation, isClockOperation } from "@rakazo/contracts";

/** The runs allowed on the approvals screen while it is open, each with its bot. */
const allowed = new Map<string, string>();

/** Called before the answer is sent, as one whose reply is lost may still have been taken. */
export function noteAllowedRuns(answer: string, cards: PendingApproval[]) {
  if (answer === "deny") return;
  for (const { bot, message } of cards) if (message.runId) allowed.set(message.runId, bot.id);
}

export const forgetAllowedRuns = () => allowed.clear();

export const allowedRunBots = () => [...new Set(allowed.values())];

/**
 * Whether that screen answers a request in place of its chat. The phone asks again before it
 * touches a calendar, and the card showed the alarm. Location and contacts are read without
 * asking, which only the open chat may do.
 */
export function answersForAllowedRun({ runId, operation }: NativeCalendarRequest) {
  return allowed.has(runId) && (isCalendarOperation(operation) || isClockOperation(operation));
}
