import { PhoneCallFact as PhoneCallFactSchema } from "@rakazo/contracts";
import type { CallingCode } from "@rakazo/core";
import {
  callableNumber,
  displayPhoneNumber,
  findSensitiveArgs,
  isKoreanNationwideNumber,
  isKoreanNumber,
  previewLine,
  say,
} from "@rakazo/core";
import { z } from "zod";
import type { FleetCardSummary } from "../approvals/approval-ask.js";
import { hidePrivate, MAX_APPROVAL_DETAIL_LENGTH, nameInTitle } from "../approvals/approval-ask.js";
import { cardText, valueRow } from "../approvals/card-rows.js";

const MAX_FACTS = 12;

const PlaceCallInput = z.object({
  to: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(80),
  goal: z.string().trim().min(1).max(600),
  facts: z.array(PhoneCallFactSchema).max(MAX_FACTS).default([]),
  /** A language name, such as "Spanish": it goes into the call agent's instructions. */
  language: z
    .string()
    .trim()
    .regex(/^[\p{L} -]{2,35}$/u)
    .optional(),
});
export type PlaceCallInput = z.infer<typeof PlaceCallInput>;

/** The approved request, normalized: what the approval card shows is exactly what is called. */
export function canonicalPlaceCall(
  args: unknown,
  callingCodes: readonly CallingCode[],
): PlaceCallInput | { error: string } {
  const parsed = PlaceCallInput.safeParse(args);
  if (!parsed.success) {
    return { error: "place_call needs to, name, goal, and at most 12 facts as {label, value}." };
  }
  const number = callableNumber(parsed.data.to, callingCodes);
  if ("error" in number) return number;
  const to = number.number;
  // Whoever answers in South Korea expects Korean, whatever language the user chats in.
  const language = parsed.data.language ?? (isKoreanNumber(to) ? "Korean" : undefined);
  return { ...parsed.data, to, ...(language && { language }) };
}

/** The approval card: who is called, what for, what it may say, and how the call goes. */
export function placeCallCardSummary(
  input: PlaceCallInput,
  secrets: string[],
  maxCallMinutes: number,
  newLine: boolean,
): FleetCardSummary {
  const found = findSensitiveArgs(input);
  const shown = (text: string) => hidePrivate(text, secrets, found);
  const rows = [
    valueRow(say("goal"), shown(input.goal)),
    ...(input.language ? [valueRow(say("language"), input.language)] : []),
    ...input.facts.map(({ label, value }) =>
      valueRow(say("mayShare", previewLine(shown(label))), shown(value)),
    ),
  ];
  return {
    title: say("call", nameInTitle(shown(input.name), secrets), displayPhoneNumber(input.to)),
    lines: [
      ...(isKoreanNumber(input.to) ? ["Calls South Korea. International rates may apply."] : []),
      ...(isKoreanNationwideNumber(input.to)
        ? ["A nationwide number like this one may not connect from abroad."]
        : []),
      cardText([], [{ rows }], MAX_APPROVAL_DETAIL_LENGTH),
      say("saysAi"),
      say("hangsUp", String(maxCallMinutes)),
      ...(newLine ? [say("newNumber")] : []),
    ],
    onceOnly: true,
  };
}

/** What the bot should do after a call to this number did not connect. */
export function notConnectedAdvice(to: string): string | undefined {
  return isKoreanNationwideNumber(to)
    ? "Nationwide numbers in South Korea may not connect from abroad. Look for the business's number with an area code and offer to call that instead."
    : undefined;
}
