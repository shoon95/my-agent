import { displayPhoneNumber, previewLine, redactSecrets, say } from "@rakazo/core";
import type { FleetCardSummary } from "../approvals/approval-ask.js";
import { MAX_APPROVAL_DETAIL_LENGTH, nameInTitle } from "../approvals/approval-ask.js";
import { cardText, valueRow } from "../approvals/card-rows.js";
import type { PlaceCallInput } from "./phone-call-service.js";

/** The approval card: who is called, what for, what it may say, and how the call goes. */
export function placeCallCardSummary(
  input: PlaceCallInput,
  secrets: string[],
  maxCallMinutes: number,
  newLine: boolean,
): FleetCardSummary {
  const shown = (text: string) => redactSecrets(text, secrets);
  const rows = [
    valueRow(say("goal"), shown(input.goal)),
    ...(input.language ? [valueRow(say("language"), input.language)] : []),
    ...input.facts.map(({ label, value }) =>
      valueRow(say("mayShare", previewLine(shown(label))), shown(value)),
    ),
  ];
  return {
    title: say("call", nameInTitle(input.name, secrets), displayPhoneNumber(input.to)),
    lines: [
      cardText([], [{ rows }], MAX_APPROVAL_DETAIL_LENGTH),
      say("saysAi"),
      say("hangsUp", String(maxCallMinutes)),
      ...(newLine ? [say("newNumber")] : []),
    ],
    onceOnly: true,
  };
}
