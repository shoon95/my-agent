import type { CardPhrase, WordedText } from "@rakazo/core";
import { say } from "@rakazo/core";
import { AUTO_REVIEW_FAILURE_REASONS, TOO_LONG_TO_REVIEW } from "./checker-reasons.js";

/** Why a card asks when no approval model gave a reason. */
export type WhyAsked = Extract<
  CardPhrase,
  "whySettings" | "whyAlways" | "whyUnsure" | "whyNoChecker"
>;

const { unexpected, ...NOT_SET_UP } = AUTO_REVIEW_FAILURE_REASONS;
/** What the server itself stores as the reason, which says nothing to the person asked. */
const SERVER_REASONS = new Map<string, CardPhrase>([
  [TOO_LONG_TO_REVIEW, "whyTooLong"],
  ...Object.values(NOT_SET_UP).map((reason) => [reason, "whyNoChecker"] as const),
  ...[
    unexpected,
    "Checker timed out.",
    "Checker failed.",
    "Checker returned no decision.",
    "Checker request was invalid.",
    "Checker is busy.",
    "Checker timed out or failed.",
  ].map((reason) => [reason, "whyUnchecked"] as const),
]);

/** The server's own reason in words apps know, or undefined for one an approval model wrote. */
export function serverReason(reason: string): WordedText | undefined {
  const phrase = SERVER_REASONS.get(reason.trim());
  return phrase && say(phrase);
}

/** Why a call that needs a person asks, from how the gate decided it. */
export function whyAsked(gate: {
  judged: boolean;
  always: boolean;
  noChecker: boolean;
  redone: boolean;
}): WhyAsked | undefined {
  if (gate.judged) return "whyUnsure";
  if (gate.always) return "whyAlways";
  if (gate.noChecker) return "whyNoChecker";
  // Asked for again by the person themselves, whatever their settings say.
  return gate.redone ? undefined : "whySettings";
}
