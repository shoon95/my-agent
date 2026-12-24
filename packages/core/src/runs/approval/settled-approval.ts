import { CARD_TITLE_ESCAPED_CHARACTERS, isApprovalAskBlock } from "../action-approval.js";

/** What answering a card that no longer waits says, such as one answered on another device. */
export const CARD_NOT_WAITING_ERROR = "This prompt is no longer awaiting an answer";

const CARD_TITLE_ESCAPE_RE = new RegExp(`\\\\(${CARD_TITLE_ESCAPED_CHARACTERS})`, "g");
/** Backslashes that read as escapes. */
const CARD_TITLE_BACKSLASH_RE = new RegExp(`\\\\(?=${CARD_TITLE_ESCAPED_CHARACTERS})`, "g");

/** A card title as plain text, without the Markdown escapes of the names in it. */
export function plainCardTitle(text: string): string {
  return text.replace(CARD_TITLE_ESCAPE_RE, "$1");
}

/** Text for a card title that `plainCardTitle` gives back as it is, with its own backslashes. */
export function cardTitleText(text: string): string {
  return text.replace(CARD_TITLE_BACKSLASH_RE, "\\\\");
}

/** Plain-text title for a settled approval row: decodes Markdown escapes and drops prompt framing. */
export function settledApprovalTitle(text: string): string {
  return plainCardTitle(text)
    .trim()
    .replace(/^Allow\s+/i, "")
    .replace(/\?$/, "");
}

/** Whether an approval card collapses into a quiet single-line row once answered. */
export function isSettledApprovalBlock(
  block: {
    kind: string;
    approvalEffectId?: string;
    actions?: Array<{ id: string; label: string }>;
    status?: string;
    outgoingDraft?: unknown;
    routineUpdate?: unknown;
    receipt?: unknown;
    instructionUpdate?: unknown;
    settingsUpdate?: unknown;
  },
  answered = block.status === "answered",
): boolean {
  return (
    answered &&
    isApprovalAskBlock(block) &&
    !block.outgoingDraft &&
    !block.routineUpdate &&
    !block.receipt &&
    !block.instructionUpdate &&
    !block.settingsUpdate
  );
}

/** What an expired card shows this viewer: a way to ask for its action again, or that someone did. */
export function approvalRedoState(
  block: { expired?: boolean; expiredFor?: string; redone?: boolean; approvalEffectId?: string },
  viewerId: string | undefined,
): "offered" | "done" | undefined {
  if (!block.expired || !block.approvalEffectId || !viewerId) return undefined;
  if (block.redone) return "done";
  return block.expiredFor === viewerId ? "offered" : undefined;
}

/** Whether a settled approval ended in an accepted (non-denied, non-cancelled, non-expired) outcome. */
export function isApprovalAccepted(
  block: {
    expired?: boolean;
    actions?: Array<{ id: string; outcome?: string }>;
  },
  answer: string | undefined,
): boolean {
  return (
    !block.expired &&
    answer !== "deny" &&
    block.actions?.find((action) => action.id === answer)?.outcome !== "cancelled"
  );
}
