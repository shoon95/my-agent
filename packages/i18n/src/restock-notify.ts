import { t } from "@lingui/core/macro";
import type { ProductItem } from "@rakazo/contracts";
import { replaceAtOutsideLinks, restockNotifyTarget } from "@rakazo/core";

/**
 * The seller's text with a full-width "＠" where an "@everyone" or "@Bot" would call bots in a
 * group. One inside a word, as in an email address, calls none and stays.
 */
const sellerText = (value: string) => value.replace(/(?<![\w-])@/g, "＠");

/** What a member's composer offers to send to watch a sold-out item, or nothing without a link. */
export function restockNotifyText(
  item: Pick<ProductItem, "title" | "href" | "variant">,
): string | undefined {
  const target = restockNotifyTarget(item);
  if (!target) return undefined;
  const title = sellerText(target.title);
  const variant = target.variant && sellerText(target.variant);
  // A link names nobody up to a bracket or quote, where a chat reads it to end.
  const url = replaceAtOutsideLinks(target.url, "%40");
  return variant
    ? t`Notify me when "${title}" (${variant}) is back in stock: ${url}`
    : t`Notify me when "${title}" is back in stock: ${url}`;
}
