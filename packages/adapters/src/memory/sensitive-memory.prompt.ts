import type { SensitiveKind } from "@rakazo/contracts";

/** Memory also knows bank accounts, which the card shown before sending has no name for. */
export type MemorySensitiveKind = SensitiveKind | "bank_account";

const NAMES: Record<MemorySensitiveKind, string> = {
  resident_number: "resident registration numbers",
  card_number: "card numbers",
  passport_number: "passport numbers",
  driver_license: "driver's license numbers",
  bank_account: "bank account numbers",
  password: "passwords",
  api_key: "API keys",
};
const named = (kinds: readonly MemorySensitiveKind[]) =>
  kinds.map((kind) => NAMES[kind]).join(", ");

export const neverInMemory = (kinds: readonly MemorySensitiveKind[]) =>
  `Nothing was saved. Memory never keeps ${named(kinds)}, even when the user asks. Save the rest again without it, and do not put it in a file, note or page instead. If they asked you to remember it, tell them you do not keep it in memory, without repeating it, and offer their Vault through request_secret (auth {"type":"command"} when it has no site, such as a door or Wi-Fi password): they can look at it there, but you cannot tell it to them later.`;

export const onlyWhenAsked = (kinds: readonly MemorySensitiveKind[]) =>
  `Nothing was saved. Memory keeps ${named(kinds)} only when the user asks you to remember them. If they did, send it again with asked true on that entry. Otherwise save the rest again without it and carry on, without mentioning this or offering to keep it.`;

export const ASKED_DESCRIPTION = "True only if the user asked you to remember it.";
