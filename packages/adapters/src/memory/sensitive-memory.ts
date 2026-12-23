import type { SemanticMemoryProvider } from "@rakazo/adapter-kit";
import {
  findSensitiveText,
  hideSensitive,
  plainNumbers,
  REDACTED_MARKER,
  redactSecrets,
} from "@rakazo/core";
import { looksLikeCredential } from "@rakazo/core/credentials";
import type { MemorySensitiveKind } from "./sensitive-memory.prompt.js";
import { neverInMemory, onlyWhenAsked } from "./sensitive-memory.prompt.js";

/** What memory keeps once the user asks. Passwords, keys and resident numbers it never does. */
const KEPT_WHEN_ASKED: ReadonlySet<MemorySensitiveKind> = new Set([
  "passport_number",
  "driver_license",
  "card_number",
  "bank_account",
]);

const LABEL = "(?:계좌|통장|bank account)(?: ?(?:번호|number))?";
const BANK = "[가-힣]{2,5}(?:은행|뱅크)|농협|신협|수협|새마을금고|카뱅";
/** Names that are everyday words too, so the number has to come right after or before them. */
const SHORT_BANK = "신한|국민|우리|하나|기업|토스|카카오";
/** What can stand between a label and its account, such as a bank or its holder. */
const BETWEEN = String.raw`(?:(?!번호|전화|문의|고객)[^\d\n]){0,20}`;
const BESIDE = String.raw`["')]?\s{0,3}(?:은|는|이|가|is)?\s{0,3}[:=]?\s{0,10}["'(]?`;
const GROUPED = String.raw`\d{2,6}(?:-\d{2,8}){2,3}`;
/** Split by blanks it counts only beside a name: a date and an amount in a row look the same. */
const SPACED = String.raw`\d{3,6}(?:[ -]\d{2,8}){2,3}`;
const BESIDE_A_NAME = String.raw`(?<value>${SPACED}|\d{11,14})`;
const BANK_ACCOUNTS = [
  `${LABEL}(?:${BETWEEN}(?<!\\+)(?=${GROUPED}|\\d{10})|${BESIDE})(?<value>${SPACED}|${GROUPED}|\\d{10,14})`,
  `(?:${BANK})${BETWEEN}(?<!\\+)(?<value>${GROUPED})`,
  `(?:${BANK}|${SHORT_BANK})${BESIDE}${BESIDE_A_NAME}`,
  `(?<![\\w+-]|\\d |번호[^\\d\\n]{0,3})${BESIDE_A_NAME}(?= ?\\(?(?:${BANK}|(?:${SHORT_BANK})(?:으?로)?(?![가-힣])))`,
].map((shape) => new RegExp(`${shape}(?!\\w|-\\d| ?원)`, "gi"));
/** Phone and business numbers and dates, which stand beside a bank's name as well. */
const NOT_AN_ACCOUNT =
  /^(?:0\d{1,3}-?\d{3,4}-?\d{4}|\d{3}-\d{2}-\d{5}|(?:19|20)\d{2}(-?)(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01]).*)$/;

function isBankAccount(written: string): boolean {
  const { length } = written.replace(/\D/g, "");
  if (length < 10 || length > 14 || /^\d+[ -]\d+$/.test(written)) return false;
  // Amounts in a row end in a round one.
  return !NOT_AN_ACCOUNT.test(written.replaceAll(" ", "-")) && !/ \d*000$/.test(written);
}

/** Each account as it is written in the text. */
function bankAccountsIn(text: string): string[] {
  const source = plainNumbers(text);
  return BANK_ACCOUNTS.flatMap((shape) =>
    [...source.matchAll(shape)].flatMap((match) => {
      const value = match.groups!.value!;
      // An amount can follow, as in "110 123 456789 50000".
      const account = [value, value.replace(/ \d+$/, "")].find(isBankAccount);
      const at = match.index + match[0].length - value.length;
      return account ? [text.slice(at, at + account.length)] : [];
    }),
  );
}

function sensitiveIn(text: string): Array<{ kind: MemorySensitiveKind; value: string }> {
  return [
    ...findSensitiveText(text),
    ...bankAccountsIn(text).map((account) => ({
      kind: "bank_account" as const,
      value: account.replace(/\D/g, ""),
    })),
  ];
}

/**
 * Why memory cannot take `text`, or nothing when it can. It names the kind and never the value.
 * A number `saved` already holds is not new, so an entry kept earlier can still be edited.
 */
export function memoryRefusal(text: string, asked: boolean, saved = ""): string | undefined {
  const found = sensitiveIn(text);
  const kept = new Set(found.length ? sensitiveIn(saved).map(({ value }) => value) : []);
  const kinds = new Set(found.flatMap(({ kind, value }) => (kept.has(value) ? [] : [kind])));
  if (looksLikeCredential(text)) kinds.add("api_key");
  const never = [...kinds].filter((kind) => !KEPT_WHEN_ASKED.has(kind));
  if (never.length) return neverInMemory(never);
  return kinds.size && !asked ? onlyWhenAsked([...kinds]) : undefined;
}

/** Text on its way to an outside memory service, which keeps what it is sent. */
export function hideFromMemory(text: string): string {
  return redactSecrets(
    hideSensitive(text, findSensitiveText(text), REDACTED_MARKER),
    bankAccountsIn(text),
  );
}

/**
 * A memory service that is given no personal number or password, whichever part of a run asks it.
 * A durable fact passes: `memoryRefusal` let it through, so the person asked for what it holds.
 */
export function withNumbersHidden(provider: SemanticMemoryProvider): SemanticMemoryProvider {
  const { recall, save, reflect, forget, retainConversation } = provider;
  const hidden: Partial<SemanticMemoryProvider> = {
    recall: (request, context) =>
      recall.call(provider, { ...request, query: hideFromMemory(request.query) }, context),
    save: (request, context) =>
      save.call(
        provider,
        request.source.kind === "durable"
          ? request
          : { ...request, content: hideFromMemory(request.content) },
        context,
      ),
    ...(reflect && {
      reflect: (request, context) =>
        reflect.call(provider, { ...request, query: hideFromMemory(request.query) }, context),
    }),
    ...(forget && {
      forget: (request, context) =>
        forget.call(
          provider,
          { ...request, ...(request.reason && { reason: hideFromMemory(request.reason) }) },
          context,
        ),
    }),
    ...(retainConversation && {
      // Read as sent, with messages joined: a password can follow in the one after its name.
      retainConversation: (request, context) =>
        retainConversation.call(
          provider,
          {
            ...request,
            turns: request.turns.map((turn) => ({
              ...turn,
              content: hideFromMemory(turn.content),
            })),
          },
          context,
        ),
    }),
  };
  return Object.assign(provider, hidden);
}
