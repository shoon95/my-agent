import type {
  ApprovalAnswerOutcome,
  NativeCalendarRequest,
  PendingApproval,
} from "@rakazo/contracts";
import { isCalendarOperation, isClockOperation, NATIVE_DEVICE_WRITES } from "@rakazo/contracts";
import { isRetryableError } from "@rakazo/core";

/** The cards allowed on the approvals screen while it is open, by message. */
const allowed = new Map<string, { runId: string; botId: string }>();

/**
 * Called before the answer is sent, as one whose reply is lost may still have been taken. What it
 * returns takes a card back once the server says it was denied or not allowed from here. One that
 * is settled may have been allowed, by an earlier press that got no reply.
 */
export function noteAllowedRuns(answer: string, cards: PendingApproval[]) {
  const added = new Set<string>();
  const allow = answer !== "deny";
  if (allow)
    for (const { bot, message } of cards) {
      if (!message.runId) continue;
      if (!allowed.has(message.id)) added.add(message.id);
      allowed.set(message.id, { runId: message.runId, botId: bot.id });
    }
  return (messageId: string, outcome: ApprovalAnswerOutcome) => {
    if (outcome === "failed" || (outcome === "done" && allow)) return;
    if (outcome !== "settled" || added.has(messageId)) allowed.delete(messageId);
  };
}

/** What a failed answer to one card says of it, in the words of an answer to several. */
export function refusalOutcome(error: unknown): ApprovalAnswerOutcome {
  return isRetryableError(error) ? "failed" : "settled";
}

export const forgetAllowedRuns = () => allowed.clear();

export const allowedRunBots = () => [...new Set([...allowed.values()].map(({ botId }) => botId))];

/**
 * Whether that screen answers a request in place of its chat: only what changes the calendar,
 * the reminders or the clock, which a card asked about. A read may answer without asking on the
 * phone, so it waits for the open chat.
 */
export function answersForAllowedRun({ runId, operation }: NativeCalendarRequest) {
  return (
    NATIVE_DEVICE_WRITES.has(operation.action) &&
    (isCalendarOperation(operation) || isClockOperation(operation)) &&
    [...allowed.values()].some((card) => card.runId === runId)
  );
}
