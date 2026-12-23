import type { RestockObservation, WatchPrice } from "@rakazo/contracts";
import { RoutineWatchSchema } from "@rakazo/contracts";
import { formatMinorAmount, parsePageAmount } from "@rakazo/core";

/** A currency named in letters, as `parsePageAmount` takes it. */
const CURRENCY_WORDS = /KRW|USD|EUR|GBP|ILS|NIS|원|ש["״]ח/giu;
const NUMBER_AND_SIGNS = /^[\d.,\s₩￦$€£₪]*$/u;
/** Structured data may write four decimals or more, as in "USD 35.5000"; three could be thousands. */
const LONG_DECIMALS = /^([^.]*\d\.\d\d)0{2,}(?=\D*$)/;
/** It writes decimals even for a currency without any, as in "KRW 48900.00". */
const ZERO_DECIMALS = /^([^.]*\d)\.0{1,2}(?=\D*$)/;

/**
 * A price given as text, or nothing when what it says is in doubt: a wrong price sends a false
 * alert, and one that cannot be read is reported. Zero is no price, and any word beside the number
 * may make it something else, such as a monthly payment or a starting price.
 */
export function readWatchPrice(text: string | undefined): WatchPrice | undefined {
  if (!text) return undefined;
  const plain = text.replace(LONG_DECIMALS, "$1").replace(ZERO_DECIMALS, "$1");
  if (!NUMBER_AND_SIGNS.test(plain.replace(CURRENCY_WORDS, ""))) return undefined;
  const price = parsePageAmount(plain);
  return price?.amount ? price : undefined;
}

/** A price as `readWatchPrice` reads it back, such as "₩50,000". */
export const watchPriceText = ({ amount, currency }: WatchPrice) =>
  formatMinorAmount(amount, currency);

/** A watch as the schedule tools and the approval card show it: its price as text, not in cents. */
export function watchToolView<Watch>(watch: Watch) {
  const maxPrice = RoutineWatchSchema.safeParse(watch).data?.maxPrice;
  return maxPrice ? { ...watch, maxPrice: watchPriceText(maxPrice) } : watch;
}

/**
 * Whether the price a check read is at or below `maxPrice`, or why the two cannot be compared, in
 * fixed words that never repeat the page's own. A sold-out item is neither: nobody can buy it.
 */
export function comparePrice(
  { availability, price, amount }: RestockObservation,
  maxPrice: WatchPrice,
): { met?: boolean; problem?: string } {
  if (availability === "unavailable") return {};
  if (amount?.currency === maxPrice.currency) return { met: amount.amount <= maxPrice.amount };
  const reason = amount
    ? `it is in ${amount.currency.toUpperCase()}, not ${maxPrice.currency.toUpperCase()}`
    : price
      ? "the page does not give it as one amount with its currency"
      : "the page names no selling price";
  return { problem: `Could not compare the price on this page: ${reason}.` };
}
