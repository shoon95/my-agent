import { t } from "@lingui/core/macro";
import type { Routine } from "@rakazo/contracts";
import { MAX_SPENDING_LIMIT } from "@rakazo/contracts";
import { errorCode, formatMinorAmount, parseLimitInput } from "@rakazo/core";
import { dateLocaleForUi } from "../i18n/i18n";
import type { SaveSend } from "../query/query";
import { assertSpaceScope, rpcQuery } from "../query/query";
import { loadBotRoutines, saveBotRoutine } from "./routine-store";

/** The price being typed, and the routine as it was when the user started. */
export type WatchPriceDraft = { shown: Routine; text: string };

type Watch = Routine["watch"];
const page = (watch: Watch | undefined) =>
  JSON.stringify([watch?.kind, watch?.url, watch?.variant ?? null]);
const price = (watch: Watch | undefined) =>
  watch?.maxPrice ? `${watch.maxPrice.amount} ${watch.maxPrice.currency}` : null;

/**
 * Saves a price watch's new price. A save replaces the whole watch, so the price goes into the
 * watch as the server has it now: what a chat or another device changed since stays. Nothing is
 * sent when the page or the price is no longer the one shown, or the server gives no price: an
 * older one would drop it and leave a restock watch.
 */
export async function saveWatchPrice(
  botId: string,
  { shown, text }: WatchPriceDraft,
  send: SaveSend,
): Promise<void> {
  if (!shown.watch?.maxPrice) return;
  const { currency } = shown.watch.maxPrice;
  const amount = parseLimitInput(text, currency);
  if (amount === null) {
    const [min, max] = [1, MAX_SPENDING_LIMIT].map((end) =>
      formatMinorAmount(end, currency, dateLocaleForUi()),
    );
    throw new Error(`${t`Enter an amount`} (${min}–${max})`);
  }
  // Where the routine is from: after a switch, neither it nor its bot is sent to the new place.
  const { queryKey } = rpcQuery("routines/list", { botId });
  const changed = async () => {
    assertSpaceScope(queryKey);
    await loadBotRoutines(botId, { fresh: true });
    return new Error(t`This routine changed. Close this and check it.`);
  };
  const rows: Routine[] = await send("routines/list", { botId });
  assertSpaceScope(queryKey);
  const now = rows.find((row) => row.id === shown.id)?.watch;
  if (!now || page(now) !== page(shown.watch)) throw await changed();
  const watch = { ...now, maxPrice: { amount, currency } };
  // Already the price typed: unchanged, or an earlier try got through and only its answer was lost.
  if (price(now) === price(watch)) return loadBotRoutines(botId, { fresh: true });
  if (price(now) !== price(shown.watch)) throw await changed();
  try {
    await saveBotRoutine(botId, { update: { routineId: shown.id, watch } });
  } catch (error) {
    throw errorCode(error) === "CONFLICT" ? await changed() : error;
  }
}
