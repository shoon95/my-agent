import { readWatchPrice } from "./routine-restock-price.js";

/**
 * Reads what an offer in a page's JSON-LD sells one item for. Many variants may point to one offer,
 * so nothing here reads a list or a text to its end: each is cut first.
 */

/** Types read of one node, and prices read of those an offer gives apart. */
const MAX_LISTED = 10;
/** A longer price, currency or term is prose. */
const MAX_FIELD = 256;

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];

export const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

/** A name given as text or as an object with a name, as schema.org allows for brands and sellers. */
export const nameOf = (value: unknown): string | undefined =>
  text(value) ?? (isObject(value) ? text(value.name) : undefined);

/** A type's local name: "https://schema.org/Product" and "schema:Product" are both "product". */
export function localName(value: string): string {
  const cut = Math.max(value.lastIndexOf("/"), value.lastIndexOf(":"), value.lastIndexOf("#"));
  return value.slice(cut + 1).toLowerCase();
}

export function types(node: Json): Set<string> {
  return new Set(
    asArray(node["@type"])
      .slice(0, MAX_LISTED)
      .flatMap((type) => (typeof type === "string" ? [localName(type)] : [])),
  );
}

/** A short field as text, such as a unit or a count; a longer one is cut. */
export const short = (value: unknown): string =>
  typeof value === "string" || typeof value === "number"
    ? String(value).slice(0, MAX_FIELD).trim()
    : "";

export function price(amount: unknown, currency: unknown): string | undefined {
  const value = typeof amount === "number" && Number.isFinite(amount) ? String(amount) : amount;
  if (typeof value !== "string" || value.length > MAX_FIELD || !value.trim()) return undefined;
  const code = short(currency);
  return code ? `${code} ${value}` : value;
}

/** Whether an item is given as anything but new, such as used, refurbished or damaged. */
export function isUsed(node: Json): boolean {
  const condition = localName(short(node.itemCondition));
  return condition !== "" && condition !== "new" && condition !== "newcondition";
}

/** Whether a price is for a stretch of time or a measure, such as a month or a kilogram. */
const isRate = (node: Json) =>
  node.billingDuration != null ||
  node.billingIncrement != null ||
  ![node.unitCode, node.unitText].every((unit) =>
    /^(?:c62|h87|ea|pce|each|piece|unit|개)?$/.test(short(unit).toLowerCase()),
  );

/**
 * Whether an offer, or a price it gives apart, is what anyone pays for one item: not a rate, a fee, a
 * list price, a member's price, a rental or a price for several.
 */
export function isSellingPrice(node: Json): boolean {
  const kind = types(node);
  const quantity = node.eligibleQuantity;
  const least = isObject(quantity) ? (quantity.minValue ?? quantity.value) : quantity;
  return (
    !isRate(node) &&
    !kind.has("deliverychargespecification") &&
    !kind.has("paymentchargespecification") &&
    ["", "saleprice"].includes(localName(short(node.priceType))) &&
    ["", "sell"].includes(localName(short(node.businessFunction))) &&
    node.validForMemberTier == null &&
    node.referenceQuantity == null &&
    !(Number(short(least)) > 1)
  );
}

/**
 * What an offer sells one item for: its own price, unless that is the rate it gives apart, else its
 * lowest, else the price it gives apart. Several of those with nothing to tell them are shown
 * together, which reads as no amount. `currency` is that of the aggregate it is under.
 */
export function sellingPrice(offer: Json, currency: unknown): string | undefined {
  if (!isSellingPrice(offer)) return undefined;
  const apart = asArray(offer.priceSpecification).slice(0, MAX_LISTED).filter(isObject);
  const code = offer.priceCurrency ?? apart[0]?.priceCurrency ?? currency;
  const priceOf = (spec: Json) => price(spec.price, spec.priceCurrency ?? code);
  const amountOf = (shown: string | undefined) => readWatchPrice(shown)?.amount ?? shown;
  const own = price(offer.price, code);
  const rates = apart.filter(isRate).map((spec) => amountOf(priceOf(spec)));
  if (own && !(rates.length && rates.includes(amountOf(own)))) return own;
  const prices = new Set(apart.filter(isSellingPrice).flatMap((spec) => priceOf(spec) ?? []));
  return price(offer.lowPrice, code) ?? ([...prices].join(" / ") || undefined);
}
