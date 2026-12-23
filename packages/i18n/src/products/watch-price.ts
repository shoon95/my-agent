import { t } from "@lingui/core/macro";
import type { Routine, SpendingCurrency, WatchPrice } from "@rakazo/contracts";
import { MAX_SPENDING_LIMIT } from "@rakazo/contracts";
import { formatMinorAmount } from "@rakazo/core";

/** What starts a watch's routine: its price, or any change. */
export function watchLabel(maxPrice: WatchPrice | null | undefined, locale: string): string {
  if (!maxPrice) return t`When something changes`;
  const price = formatMinorAmount(maxPrice.amount, maxPrice.currency, locale);
  return t`When the price is ${price} or less`;
}

/** What a price field says of an amount `parseLimitInput` does not take. */
export function watchAmountHelp(currency: SpendingCurrency, locale: string): string {
  const [min, max] = [1, MAX_SPENDING_LIMIT].map((end) => formatMinorAmount(end, currency, locale));
  return `${t`Enter an amount`} (${min}–${max})`;
}

/**
 * When a price watch last checked its page and what it saw there, in no words of the page's own.
 * With `compared`, also on which side of the watch's price it was. Null before a first check, as
 * after its price changes.
 */
export function priceCheckText(
  { watch, watchState }: Pick<Routine, "watch" | "watchState">,
  locale: string,
  { compared = false } = {},
): string | null {
  if (!watch?.maxPrice || !watchState) return null;
  const time = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const;
  const checkedAt = new Date(watchState.checkedAt).toLocaleString(locale, time);
  return t`Last check ${checkedAt}: ${seenPrice(watchState, watch.maxPrice, locale, compared)}`;
}

function seenPrice(
  { outcome, detail, restock }: NonNullable<Routine["watchState"]>,
  wanted: WatchPrice,
  locale: string,
  compared: boolean,
): string {
  // A failed check keeps what an earlier one saw, so only its reason is about this check.
  const seen = outcome === "failed" ? undefined : restock;
  const price = seen?.amount && formatMinorAmount(seen.amount.amount, seen.amount.currency, locale);
  if (seen?.availability === "unavailable") return t`Out of stock` + (price ? `, ${price}` : "");
  if (price && seen?.amount?.currency === wanted.currency) {
    if (!compared) return price;
    return seen.amount.amount <= wanted.amount
      ? t`${price}, at or below the target price`
      : t`${price}, above the target price`;
  }
  const reason = (outcome === "failed" && detail) || "";
  const page = /^(?:Product page check returned status (\d+)|Could not check the product page)\.$/;
  const closed = page.exec(reason);
  if (closed) return t`Could not open the product page` + (closed[1] ? ` (${closed[1]})` : "");
  const other = seen?.amount?.currency ?? /: it is in ([A-Z]{3}), not /.exec(reason)?.[1];
  if (other) {
    const currency = other.toUpperCase();
    return t`The page only shows a price in ${currency}, so it could not be compared`;
  }
  if (reason && !reason.startsWith("Could not compare the price on this page:")) return reason;
  return t`Could not read a price on the page`;
}
