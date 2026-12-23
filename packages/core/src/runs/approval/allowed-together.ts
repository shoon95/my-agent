import { REDACTED_MARKER } from "../../messages/events.js";

/**
 * The only actions one press can allow on several cards: each adds one new thing of the owner's,
 * which deleting it takes back. An event names no guests, but a connected account's calendar can be
 * another person's or a team's, so only one on the device counts, which names the calendar and asks
 * again. Archiving a bot does not: restoring it leaves off its one-time routines and stopped runs.
 * Anything else, and any tool added later, is allowed one card at a time.
 */
function addsOnlyToOwn({ kind, request }: { kind: string; request: unknown }): boolean {
  if (kind === "create_calendar_event") {
    const { calendar } = (request ?? {}) as { calendar?: { source?: unknown } | null };
    return calendar?.source === "device";
  }
  return kind === "create_reminder" || kind === "create_space";
}

/** A card cut at its length limit ends in an ellipsis, and a hidden value leaves its marker. */
const showsAll = (text = "") => !text.endsWith("…") && !text.includes(REDACTED_MARKER);

/** Whether a card can be allowed along with others, by the stored call it would run. */
export function allowedTogether(
  call: { kind: string; request: unknown },
  card: { text: string; detail?: string },
): boolean {
  return addsOnlyToOwn(call) && showsAll(card.text) && showsAll(card.detail);
}
