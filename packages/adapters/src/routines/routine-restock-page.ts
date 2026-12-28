import type { RestockObservation, WatchPrice } from "@rakazo/contracts";
import { decodeHtmlEntities, RESTOCK_VARIANT_MAX } from "@rakazo/contracts";
import { flatProductText } from "@rakazo/core";
import { pageKey, queryKey, queryWithin, watchedQueries } from "./routine-restock-address.js";
import type { Json } from "./routine-restock-offer.js";
import {
  asArray,
  isObject,
  isSellingPrice,
  isUsed,
  localName,
  nameOf,
  price,
  sellingPrice,
  short,
  text,
  types,
} from "./routine-restock-offer.js";
import { readWatchPrice } from "./routine-restock-price.js";

/**
 * Reads whether a product, or one of its variants, can be bought from a page's structured data:
 * JSON-LD, a JSON product, then Open Graph or microdata tags. Every scan is a single pass with no
 * backtracking patterns, and every walk is bounded, so a hostile page costs linear time.
 */

type Availability = "available" | "unavailable";
/** `aggregate` marks an offer that sums up the offers listed under it. */
type Offer = {
  labels: string[];
  /** What the offer calls the option it sells. */
  name?: string;
  availability?: Availability;
  price?: string;
  seller?: string;
  aggregate?: boolean;
  /** Left out of the lowest price: a used item, unless all are, or a price with other terms. */
  special?: "used" | "terms";
  /** The address of this offer, such as a variant's own query. */
  url?: string;
};
/** `urls` are the addresses the data names for the product, to tell it from related ones. */
type ProductFacts = { name?: string; seller?: string; offers: Offer[]; urls: string[] };

const MAX_LD_BLOCKS = 30;
const MAX_DEPTH = 32;
const MAX_NODES = 5_000;
const MAX_OFFERS = 500;
/** Offer nodes one page's JSON-LD may queue in all, however its references fan out. */
const MAX_OFFER_STEPS = MAX_NODES * 10;
const MAX_JSON_PRODUCTS = 50;
const MAX_ITEM_SCOPES = 1_000;
/** Text read for one microdata field, and how many fields may read text at once. */
const MAX_ITEM_TEXT = 256;
const MAX_TEXT_FIELDS = 4;

const AVAILABILITY: Record<string, Availability> = {
  instock: "available",
  limitedavailability: "available",
  onlineonly: "available",
  instoreonly: "available",
  availablefororder: "available",
  outofstock: "unavailable",
  oos: "unavailable",
  soldout: "unavailable",
  discontinued: "unavailable",
  backorder: "unavailable",
  preorder: "unavailable",
  presale: "unavailable",
};

const PRODUCT_TAGS = new Set([
  "product:availability",
  "og:availability",
  "product:price:amount",
  "product:price:currency",
  "product:sale_price:amount",
  "product:sale_price:currency",
  "og:price:amount",
  "og:price:currency",
  "og:image",
  "og:title",
  "og:site_name",
  "og:url",
]);
/** Products a page recommends, never the one it sells. */
const RELATED_KEYS = new Set(["isRelatedTo", "isSimilarTo"]);
const ITEM_PROPS = new Set([
  "availability",
  "price",
  "lowprice",
  "pricecurrency",
  "name",
  "sku",
  "url",
  "itemcondition",
]);
const RELATED_PROPS = new Set(["isrelatedto", "issimilarto"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/**
 * What a product page says about the item, or the variant asked for, right now. `pageUrls` are the
 * watched address and the one the page was served from, to pick the product the page is about.
 * With `currency`, for a watch on the price, it also reads the lowest price on offer in it.
 */
export function readRestockPage(
  text: string,
  contentType: string | null,
  variant?: string,
  pageUrls: readonly string[] = [],
  currency?: WatchPrice["currency"],
): RestockObservation {
  // Each source in turn: JSON-LD or a JSON product, then microdata.
  let sources: ProductFacts[][];
  let tags: PageTags = { meta: new Map(), props: new Map(), canonical: undefined };
  if (isJson(text, contentType)) {
    const data = parseBounded(text);
    const linked = jsonLdProducts([data]);
    sources = [linked.length ? linked : jsonProducts(data)];
  } else {
    const page = scanHtml(text);
    tags = page;
    sources = [jsonLdProducts(page.ldBlocks.map(parseBounded)), page.products];
  }
  const base = pageUrls[0];
  const queries = watchedQueries(pageUrls, base);
  const urls = [...pageUrls, tags.canonical, tags.meta.get("og:url")].flatMap((url) =>
    url ? [url] : [],
  );
  let structured: RestockObservation | undefined;
  // Offers that give stock for other variants but not the one asked for: the page's own tags
  // describe its default variant, so they never stand in for this one.
  let variantUnlisted = false;
  for (const products of sources) {
    const chosen = primaryProduct(products, variant, urls, tags.meta.get("og:title"), base);
    if (!chosen) continue;
    const seen = observe(chosen, variant, currency, queries, base);
    if (seen.availability !== "unknown") return clean(seen);
    structured ??= seen;
    if (variant && chosen.offers.some((offer) => offer.availability)) variantUnlisted = true;
  }
  if (structured && variantUnlisted) return clean(structured);
  const fallback = observe(tagFacts(tags, currency), variant, currency);
  if (!structured || fallback.availability !== "unknown")
    return clean({
      ...fallback,
      productName: structured?.productName ?? fallback.productName,
      seller: structured?.seller ?? fallback.seller,
    });
  return clean(structured);
}

/**
 * The photo a listing's page gives for itself, as an absolute address. A page that fills in its
 * listing by script can carry the tags of the whole site instead: they name the site's front page
 * as the page's address, and their photo is the site's logo, so that page gives none.
 */
export function pagePhotoUrl(html: string, pageUrl: string): string | undefined {
  const { meta } = scanHtml(html);
  const about = meta.get("og:url")?.trim();
  if (about && isFrontPage(about, pageUrl) && !isFrontPage(pageUrl)) return undefined;
  const image = meta.get("og:image")?.trim();
  return image && URL.canParse(image, pageUrl) ? new URL(image, pageUrl).href : undefined;
}

function isFrontPage(url: string, base?: string): boolean {
  if (!URL.canParse(url, base)) return false;
  const { pathname, search } = new URL(url, base);
  return pathname === "/" && !search;
}

/** The one product that `matches`, or none when no product or several do. */
function only(products: ProductFacts[], matches: (facts: ProductFacts) => boolean) {
  const found = products.filter(matches);
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The product a page is about. With several, it is the one at the page's own address with its
 * query, else at its address, else the only one with the variant asked for, else the one the
 * page's title names, each narrowed to those at the page's address when there are any. When none
 * of these tells, there is no guess, so the page's other tags decide or the stock stays unknown.
 */
function primaryProduct(
  products: ProductFacts[],
  variant: string | undefined,
  pageUrls: string[],
  title: string | undefined,
  base: string | undefined,
): ProductFacts | undefined {
  if (products.length <= 1) return products[0];
  const queries = watchedQueries(pageUrls, base);
  const atQuery = queries.size
    ? only(products, (facts) => facts.urls.some((url) => queries.has(queryKey(url, base))))
    : undefined;
  if (atQuery) return atQuery;
  const paths = new Set(pageUrls.map((url) => pageKey(url, base)).filter(Boolean));
  const atPage = products.filter((facts) =>
    facts.urls.some((url) => paths.has(pageKey(url, base))),
  );
  if (atPage.length === 1) return atPage[0];
  const pool = atPage.length ? atPage : products;
  const named = variant
    ? only(pool, (facts) => matchingOffers(facts.offers, variant).length > 0)
    : undefined;
  if (named) return named;
  const titled = title ? words(title).join(" ") : "";
  return titled
    ? only(pool, (facts) => Boolean(facts.name) && words(facts.name!).join(" ") === titled)
    : undefined;
}

function isJson(text: string, contentType: string | null): boolean {
  const type = contentType?.toLowerCase() ?? "";
  if (type.includes("json")) return true;
  const start = text.trimStart();
  return start.startsWith("{") || start.startsWith("[");
}

/** Parsed JSON within the depth limit, or null for anything malformed or too deep. */
function parseBounded(text: string): unknown {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const pending: { value: unknown; depth: number }[] = [{ value: data, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (value === null || typeof value !== "object") continue;
    if (depth > MAX_DEPTH || ++nodes > MAX_NODES * 10) return null;
    for (const child of Object.values(value)) {
      if (child !== null && typeof child === "object")
        pending.push({ value: child, depth: depth + 1 });
    }
  }
  return data;
}

function availability(value: unknown): Availability | undefined {
  if (typeof value === "boolean") return value ? "available" : "unavailable";
  let key = "";
  for (const char of localName(short(value))) if (/[a-z]/.test(char)) key += char;
  return Object.hasOwn(AVAILABILITY, key) ? AVAILABILITY[key] : undefined;
}

const stringsOf = (node: Json, keys: readonly string[], max = Infinity) =>
  keys.flatMap((key) => {
    const value = node[key];
    const given = typeof value === "string" ? value.slice(0, max) : "";
    return given.trim() ? [given] : [];
  });

/** Labels to match a variant against, each cut to a bound so matching stays cheap. */
const labelsOf = (node: Json, keys: readonly string[]) => stringsOf(node, keys, MAX_ITEM_TEXT);

const VARIANT_KEYS = ["name", "sku", "color", "size", "material", "pattern"] as const;
const OFFER_KEYS = ["name", "sku"] as const;
const PRODUCT_OPTION_KEYS = VARIANT_KEYS.filter((key) => key !== "name");
const OPTION_NAME_KEYS = PRODUCT_OPTION_KEYS.filter((key) => key !== "sku");

/**
 * A node another one points to by `@id` alone, as an offer or a group's variant listed apart in a
 * `@graph`: an offer reference resolves only to an offer, a variant only to a product.
 */
type Resolve = (node: Json, kind?: "offer" | "product") => Json;

const REFERENCED_KINDS = { offer: ["offer", "aggregateoffer"], product: ["product"] } as const;

/**
 * Each offer and product node the documents name with an `@id`, the first one for each, up to a
 * bound, and the ids a group lists as its variants, which are read as part of that group.
 */
function nodesById(documents: unknown[]): { resolve: Resolve; variantIds: Set<string> } {
  const byId = new Map<string, Json>();
  const variantIds = new Set<string>();
  let nodes = 0;
  const pending = documents.map((value) => ({ value, depth: 0 }));
  for (let head = 0; head < pending.length && nodes < MAX_NODES; head += 1) {
    const { value, depth } = pending[head]!;
    nodes += 1;
    if (depth > MAX_DEPTH) continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ value: item, depth: depth + 1 });
      continue;
    }
    if (!isObject(value)) continue;
    const id = text(value["@id"]);
    const kind = types(value);
    if (
      id &&
      !byId.has(id) &&
      (kind.has("offer") || kind.has("aggregateoffer") || kind.has("product"))
    )
      byId.set(id, value);
    if (kind.has("productgroup"))
      for (const variant of asArray(value.hasVariant).slice(0, MAX_OFFERS)) {
        const variantId = isObject(variant) ? text(variant["@id"]) : undefined;
        if (variantId) variantIds.add(variantId);
      }
    for (const [key, child] of Object.entries(value))
      if (!RELATED_KEYS.has(key)) pending.push({ value: child, depth: depth + 1 });
  }
  // What the reference itself says wins over the node it points to.
  const resolve: Resolve = (node, kind = "offer") => {
    const id = text(node["@id"]);
    const target = id ? byId.get(id) : undefined;
    if (!target || target === node) return node;
    const targetKinds = types(target);
    return REFERENCED_KINDS[kind].some((name) => targetKinds.has(name))
      ? { ...target, ...node }
      : node;
  };
  return { resolve, variantIds };
}

/** Each schema.org Product, ProductGroup or loose Offer in the given JSON-LD documents. */
function jsonLdProducts(documents: unknown[]): ProductFacts[] {
  const { resolve, variantIds } = nodesById(documents);
  const budget: Budget = { steps: MAX_OFFER_STEPS };
  const products: ProductFacts[] = [];
  const loose: Offer[] = [];
  let nodes = 0;
  const pending = documents.map((value) => ({ value, depth: 0 }));
  for (let head = 0; head < pending.length && nodes < MAX_NODES; head += 1) {
    const { value, depth } = pending[head]!;
    nodes += 1;
    if (depth > MAX_DEPTH) continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ value: item, depth: depth + 1 });
      continue;
    }
    if (!isObject(value)) continue;
    const kind = types(value);
    if (kind.has("productgroup")) products.push(productGroup(value, resolve, budget));
    else if (kind.has("product")) {
      // A group's variant listed apart is read with its group, not as another product.
      const id = text(value["@id"]);
      if (!id || !variantIds.has(id)) products.push(product(value, resolve, budget));
    } else if (kind.has("offer") || kind.has("aggregateoffer"))
      loose.push(...offers(value, [], resolve, budget));
    else
      for (const [key, child] of Object.entries(value))
        if (!RELATED_KEYS.has(key)) pending.push({ value: child, depth: depth + 1 });
  }
  if (!products.length && loose.length) products.push({ offers: loose, urls: [] });
  return products;
}

/** The addresses a product node gives for itself and its offers. */
function urlsOf(node: Json, resolve: Resolve): string[] {
  const own = [text(node.url), text(node["@id"])];
  const offered = asArray(node.offers).map((offer) =>
    isObject(offer) ? text(resolve(offer).url) : undefined,
  );
  return [...own, ...offered].flatMap((url) => (url ? [url] : []));
}

/**
 * A product page's sku and options label its offers, so a page for one variant matches it. Its
 * name labels only an offer that names none of its own, so the title's words never stand in for
 * an offer's variant.
 */
function product(node: Json, resolve: Resolve, budget: Budget): ProductFacts {
  return {
    name: text(node.name),
    seller: nameOf(node.brand),
    offers: offers(
      node.offers,
      labelsOf(node, PRODUCT_OPTION_KEYS),
      resolve,
      budget,
      labelsOf(node, ["name"]),
    ),
    urls: urlsOf(node, resolve),
  };
}

function productGroup(node: Json, resolve: Resolve, budget: Budget): ProductFacts {
  const facts: ProductFacts = {
    name: text(node.name),
    seller: nameOf(node.brand),
    offers: offers(node.offers, [], resolve, budget),
    urls: urlsOf(node, resolve),
  };
  // The offers of every variant together stay within one bound.
  for (const listed of asArray(node.hasVariant).slice(0, MAX_OFFERS)) {
    if (facts.offers.length >= MAX_OFFERS) break;
    if (!isObject(listed)) continue;
    const variant = resolve(listed, "product");
    const labels = labelsOf(variant, VARIANT_KEYS);
    const name = labelsOf(variant, ["name"])[0] ?? labelsOf(variant, OPTION_NAME_KEYS).join(" / ");
    const found = offers(
      variant.offers,
      labels,
      resolve,
      budget,
      [],
      MAX_OFFERS - facts.offers.length,
    );
    for (const offer of found) {
      offer.name ??= name;
      if (isUsed(variant)) offer.special ??= "used";
    }
    facts.offers.push(...(found.length ? found : [{ labels }]));
    facts.urls.push(...urlsOf(variant, resolve));
  }
  return facts;
}

/** How many more offer nodes the page's JSON-LD may queue, shared by every product on it. */
type Budget = { steps: number };

/**
 * Offers, whether one, a list or an AggregateOffer holding more, each with the labels it carries.
 * A node reached again by its `@id` is read once, and every node queued counts against `budget`.
 */
function offers(
  value: unknown,
  labels: string[],
  resolve: Resolve,
  budget: Budget,
  fallback: string[] = [],
  limit = MAX_OFFERS,
): Offer[] {
  const found: Offer[] = [];
  const pending: { item: unknown; depth: number; currency?: unknown }[] = [];
  const queue = (items: unknown, depth: number, currency?: unknown) => {
    if (budget.steps <= 0) return;
    for (const item of asArray(items).slice(0, Math.min(MAX_OFFERS, budget.steps))) {
      budget.steps -= 1;
      pending.push({ item, depth, currency });
    }
  };
  queue(value, 0);
  const seen = new Set<string>();
  for (let head = 0; head < pending.length && found.length < limit; head += 1) {
    const { item: given, depth, currency } = pending[head]!;
    if (!isObject(given) || depth > 4) continue;
    const item = resolve(given);
    const id = text(item["@id"]);
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    const aggregate = item.offers !== undefined || types(item).has("aggregateoffer");
    if (item.offers !== undefined) queue(item.offers, depth + 1, item.priceCurrency ?? currency);
    const own = labelsOf(item, OFFER_KEYS);
    found.push({
      labels: [...labels, ...(own.length ? own : fallback)],
      name: labelsOf(item, ["name"])[0],
      availability: availability(item.availability),
      price: sellingPrice(item, currency),
      special: isUsed(item) ? "used" : isSellingPrice(item) ? undefined : "terms",
      seller: nameOf(item.seller),
      url: text(item.url),
      ...(aggregate ? { aggregate } : {}),
    });
  }
  return found;
}

const JSON_VARIANT_KEYS = [
  "title",
  "name",
  "public_title",
  "sku",
  "option1",
  "option2",
  "option3",
] as const;

const JSON_URL_KEYS = ["url", "permalink", "link", "href"] as const;

/**
 * Plain JSON products: each object with a variants list or an `available` flag, up to a bound. A
 * numeric price is left out, since a feed may count it in minor units.
 */
function jsonProducts(data: unknown): ProductFacts[] {
  const found: ProductFacts[] = [];
  const pending = [{ value: data, depth: 0 }];
  let nodes = 0;
  for (
    let head = 0;
    head < pending.length && nodes < MAX_NODES && found.length < MAX_JSON_PRODUCTS;
    head += 1
  ) {
    const { value, depth } = pending[head]!;
    nodes += 1;
    if (depth > MAX_DEPTH) continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push({ value: item, depth: depth + 1 });
      continue;
    }
    if (!isObject(value)) continue;
    const variants = Array.isArray(value.variants) ? value.variants.filter(isObject) : [];
    if (!variants.length && typeof value.available !== "boolean") {
      for (const child of Object.values(value)) pending.push({ value: child, depth: depth + 1 });
      continue;
    }
    const listed = variants.slice(0, MAX_OFFERS).map((variant) => ({
      labels: labelsOf(variant, JSON_VARIANT_KEYS),
      availability: availability(variant.available),
      price: text(variant.price),
      url: text(variant.url),
    }));
    found.push({
      name: text(value.title) ?? text(value.name),
      seller: nameOf(value.vendor) ?? nameOf(value.brand),
      urls: stringsOf(value, JSON_URL_KEYS),
      offers: listed.length
        ? listed
        : [{ labels: [], availability: availability(value.available), price: text(value.price) }],
    });
  }
  return found;
}

type PageTags = {
  meta: Map<string, string>;
  props: Map<string, string>;
  /** The page's canonical address, from its link tag. */
  canonical: string | undefined;
};

/**
 * Open Graph and microdata tags read as one product with one offer, labelled by its name and sku.
 * A watch on the price (`currency`) skips a price outside any product: it may be another item's.
 */
function tagFacts({ meta, props }: PageTags, currency?: WatchPrice["currency"]): ProductFacts {
  // The first tag that names a stock state, so an empty or unknown one never hides the next.
  const state = [
    meta.get("product:availability"),
    meta.get("og:availability"),
    props.get("availability"),
  ]
    .map(availability)
    .find(Boolean);
  const amount =
    meta.get("product:price:amount") ??
    meta.get("og:price:amount") ??
    (currency ? undefined : props.get("price"));
  const code =
    meta.get("product:price:currency") ??
    meta.get("og:price:currency") ??
    props.get("pricecurrency");
  // Beside a sale price, the plain price is what the item cost before.
  const sale = price(
    meta.get("product:sale_price:amount"),
    meta.get("product:sale_price:currency") ?? code,
  );
  const name = meta.get("og:title") ?? props.get("name");
  const labels = [name, props.get("sku")].flatMap((label) => (label?.trim() ? [label] : []));
  return {
    name,
    seller: meta.get("og:site_name"),
    offers: [
      { labels, availability: state, price: readWatchPrice(sale) ? sale : price(amount, code) },
    ],
    urls: [],
  };
}

/**
 * A microdata item. A product's fields and offers are its own; another item's fields count only
 * outside any product, and a related product's count nowhere.
 */
type ItemScope = {
  kind: "product" | "offer" | "other";
  aggregate: boolean;
  related: boolean;
  props: Map<string, string>;
  product?: ItemScope;
  offers: ItemScope[];
};

/** Where a field read inside `scope` belongs: its product or offer, the page, or nowhere. */
function fieldsFor(scope: ItemScope | undefined, page: Map<string, string>) {
  if (!scope) return page;
  if (scope.related) return undefined;
  if (!scope.product) return page;
  return scope.kind === "other" ? undefined : scope.props;
}

function setFields(target: Map<string, string> | undefined, names: string[], value: string) {
  if (!target || !value.trim()) return;
  for (const name of names) if (ITEM_PROPS.has(name) && !target.has(name)) target.set(name, value);
}

/** A field that reads its element's text, gathered up to a bound until the element closes. */
type TextField = { names: string[]; target: Map<string, string>; text: string };
type OpenElement = { name: string; scope: ItemScope | undefined; field?: TextField };

/**
 * The first answer each tag gives, each microdata product, and the JSON-LD blocks to read, in one
 * pass over the page. Open elements are kept on a stack that a closing tag pops back to its own,
 * so each element is pushed and popped once.
 */
function scanHtml(html: string): PageTags & { ldBlocks: string[]; products: ProductFacts[] } {
  // ASCII-only lowering keeps every index the same as in the page.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const meta = new Map<string, string>();
  const props = new Map<string, string>();
  const ldBlocks: string[] = [];
  const items: ItemScope[] = [];
  const open: OpenElement[] = [];
  const openCount = new Map<string, number>();
  const fields: TextField[] = [];
  let scopes = 0;
  let canonical: string | undefined;
  const pop = () => {
    const element = open.pop()!;
    openCount.set(element.name, openCount.get(element.name)! - 1);
    if (element.field) {
      fields.splice(fields.indexOf(element.field), 1);
      setFields(element.field.target, element.field.names, decodeHtmlEntities(element.field.text));
    }
    return element.name;
  };
  let at = lower.indexOf("<");
  while (at !== -1) {
    let next: number;
    if (lower.startsWith("<!--", at)) {
      const close = lower.indexOf("-->", at + 4);
      if (close === -1) break;
      next = close + 3;
    } else {
      const end = tagEnd(html, at + 1);
      if (end === -1) break;
      next = end + 1;
      const name = tagName(lower, at + 1, end);
      if (!name && lower[at + 1] === "/") {
        const closing = tagName(lower, at + 2, end);
        if (openCount.get(closing)) while (pop() !== closing);
      } else if (name) {
        const attributes = tagAttributes(html.slice(at + 1, end));
        if (name === "script" || name === "style") {
          const close = closingTag(lower, name, next);
          if (close === -1) break;
          if (
            name === "script" &&
            attributes.get("type")?.trim().toLowerCase() === "application/ld+json" &&
            ldBlocks.length < MAX_LD_BLOCKS
          )
            ldBlocks.push(html.slice(next, close));
          next = close;
        } else {
          const property = (attributes.get("property") ?? attributes.get("name"))?.toLowerCase();
          const content = attributes.get("content");
          if (name === "meta" && property && PRODUCT_TAGS.has(property) && content !== undefined)
            if (!meta.has(property)) meta.set(property, content);
          if (
            name === "link" &&
            canonical === undefined &&
            attributes.get("rel")?.toLowerCase().split(/\s+/).includes("canonical")
          )
            canonical = attributes.get("href");
          const names = attributes.get("itemprop")?.toLowerCase().split(/\s+/) ?? [];
          const scope = open.at(-1)?.scope;
          const element: OpenElement = { name, scope };
          if (attributes.has("itemscope") && scopes < MAX_ITEM_SCOPES) {
            scopes += 1;
            element.scope = itemScope(attributes.get("itemtype"), names, scope, items);
          } else if (names.length) {
            const target = fieldsFor(scope, props);
            // As microdata reads them: a data or meter element's value before its text.
            const given =
              content ??
              (name === "data" || name === "meter" ? attributes.get("value") : undefined) ??
              attributes.get("href");
            if (given !== undefined) setFields(target, names, given);
            else if (target && fields.length < MAX_TEXT_FIELDS) {
              element.field = { names, target, text: "" };
            }
          }
          if (!VOID_TAGS.has(name) && html[end - 1] !== "/") {
            open.push(element);
            openCount.set(name, (openCount.get(name) ?? 0) + 1);
            if (element.field) fields.push(element.field);
          }
        }
      }
    }
    const following = lower.indexOf("<", next);
    for (const field of fields) {
      if (field.text.length >= MAX_ITEM_TEXT) continue;
      const stop = following === -1 ? html.length : following;
      field.text += html.slice(next, Math.min(stop, next + MAX_ITEM_TEXT - field.text.length));
    }
    at = following;
  }
  while (open.length) pop();
  return { meta, props, canonical, ldBlocks, products: items.map(microdataProduct) };
}

/** A new microdata item inside `parent`, added to `products` when it is a product of the page. */
function itemScope(
  itemtype: string | undefined,
  names: string[],
  parent: ItemScope | undefined,
  products: ItemScope[],
): ItemScope {
  const kinds = new Set((itemtype ?? "").split(/\s+/).filter(Boolean).map(localName));
  const kind = kinds.has("product")
    ? "product"
    : kinds.has("offer") || kinds.has("aggregateoffer")
      ? "offer"
      : "other";
  const scope: ItemScope = {
    kind,
    aggregate: kinds.has("aggregateoffer"),
    related: Boolean(parent?.related) || names.some((name) => RELATED_PROPS.has(name)),
    props: new Map(),
    product: parent?.product,
    offers: [],
  };
  if (scope.related) return scope;
  if (kind === "product") {
    scope.product = scope;
    products.push(scope);
  } else if (
    kind === "offer" &&
    names.includes("offers") &&
    scope.product &&
    scope.product.offers.length < MAX_OFFERS
  )
    scope.product.offers.push(scope);
  return scope;
}

/** A microdata product, its sku labelling its offers as a JSON-LD product's does. */
function microdataProduct({ props, offers }: ItemScope): ProductFacts {
  const name = props.get("name");
  const sku = labelsOf(Object.fromEntries(props), ["sku"]);
  const offerOf = (fields: Map<string, string>, labels: string[], aggregate: boolean): Offer => ({
    labels,
    name: fields.get("name"),
    availability: availability(fields.get("availability")),
    price: price(fields.get("price") ?? fields.get("lowprice"), fields.get("pricecurrency")),
    url: fields.get("url"),
    special: isUsed({ itemCondition: fields.get("itemcondition") }) ? "used" : undefined,
    ...(aggregate ? { aggregate } : {}),
  });
  const listed = offers.map((offer) => {
    const own = labelsOf(Object.fromEntries(offer.props), OFFER_KEYS);
    return offerOf(
      offer.props,
      [...sku, ...(own.length ? own : name ? [name] : [])],
      offer.aggregate,
    );
  });
  // The product's own stock counts after its offers', as an aggregate's does.
  if (!listed.length || props.has("availability") || props.has("price"))
    listed.push(offerOf(props, [...sku, ...(name ? [name] : [])], listed.length > 0));
  const urls = [props.get("url"), ...offers.map((offer) => offer.props.get("url"))];
  return { name, offers: listed, urls: urls.flatMap((url) => (url ? [url] : [])) };
}

/** Where `</name` closes the element, never a longer name such as `</scripture>`, or -1. */
function closingTag(lower: string, name: string, from: number): number {
  const opener = `</${name}`;
  for (let at = lower.indexOf(opener, from); at !== -1; at = lower.indexOf(opener, at + 1)) {
    const after = lower[at + opener.length];
    if (after === undefined || after === ">" || after === "/" || isSpace(after)) return at;
  }
  return -1;
}

const isSpace = (char: string | undefined) =>
  char === " " || char === "\n" || char === "\t" || char === "\r" || char === "\f";

/** Where a tag closes: the first ">" outside a quoted attribute value, or -1 if it never does. */
function tagEnd(html: string, from: number): number {
  let quote = "";
  let afterEquals = false;
  for (let index = from; index < html.length; index += 1) {
    const char = html[index]!;
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === ">") return index;
    if ((char === '"' || char === "'") && afterEquals) quote = char;
    if (char === "=") afterEquals = true;
    else if (!isSpace(char)) afterEquals = false;
  }
  return -1;
}

/** An opening tag's lowercase name, or "" for a closing tag, comment or declaration. */
function tagName(lower: string, from: number, end: number): string {
  let index = from;
  while (index < end) {
    const char = lower[index]!;
    if (!((char >= "a" && char <= "z") || (char >= "0" && char <= "9") || char === "-")) break;
    index += 1;
  }
  return lower.slice(from, index);
}

function tagAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  let index = 0;
  while (index < tag.length && !isSpace(tag[index]) && tag[index] !== "/") index += 1;
  while (index < tag.length) {
    while (index < tag.length && (isSpace(tag[index]) || tag[index] === "/")) index += 1;
    const nameStart = index;
    while (index < tag.length && !isSpace(tag[index]) && tag[index] !== "=" && tag[index] !== "/")
      index += 1;
    const name = tag.slice(nameStart, index).toLowerCase();
    while (index < tag.length && isSpace(tag[index])) index += 1;
    let value = "";
    if (tag[index] === "=") {
      index += 1;
      while (index < tag.length && isSpace(tag[index])) index += 1;
      const quote = tag[index];
      if (quote === '"' || quote === "'") {
        const close = tag.indexOf(quote, index + 1);
        const stop = close === -1 ? tag.length : close;
        value = tag.slice(index + 1, stop);
        index = stop + 1;
      } else {
        const valueStart = index;
        while (index < tag.length && !isSpace(tag[index])) index += 1;
        value = tag.slice(valueStart, index);
      }
    }
    if (name && !attributes.has(name)) attributes.set(name, decodeHtmlEntities(value));
    if (index === nameStart) index += 1;
  }
  return attributes;
}

/** Words of a label, lowercase, so "Blue / M" and "blue-m" match. */
function words(value: string): string[] {
  return (
    value
      .toLowerCase()
      // "Men's" is one word, never "men" and a size "s".
      .replace(/['’]/g, "")
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
  );
}

/** One label that is the variant asked for, word for word, such as its sku or full name. */
function exactLabel(offer: Offer, variant: string): string | undefined {
  const wanted = words(variant).join(" ");
  return offer.labels.find((label) => words(label).join(" ") === wanted);
}

/**
 * The offers that are the variant asked for: one label naming it exactly, else every word of it
 * among all of the offer's labels together, so a color and a size given apart still match. Each
 * label is split into words once.
 */
function matchingOffers(offers: Offer[], variant: string): Offer[] {
  const wanted = words(variant);
  const phrase = wanted.join(" ");
  const read = offers.map((offer) => ({ offer, labels: offer.labels.map(words) }));
  const same = read.filter(({ labels }) => labels.some((label) => label.join(" ") === phrase));
  if (same.length) return same.map(({ offer }) => offer);
  if (!wanted.length) return [];
  return read
    .filter(({ labels }) => {
      const have = new Set(labels.flat());
      return wanted.every((word) => have.has(word));
    })
    .map(({ offer }) => offer);
}

/**
 * The stock of the product, or of the variant asked for. A variant is read only from offers that
 * name it, never from the product as a whole, so another variant's stock never counts.
 */
function observe(
  facts: ProductFacts,
  variant: string | undefined,
  currency: WatchPrice["currency"] | undefined,
  queries: ReadonlySet<string> = new Set(),
  base?: string,
): RestockObservation {
  const matched = variant
    ? matchingOffers(facts.offers, variant)
    : offersAt(facts, queries, base, currency !== undefined);
  // An aggregate's own stock counts only when none of the offers under it says.
  const concrete = matched.filter((offer) => !offer.aggregate);
  const told = concrete.some((offer) => offer.availability);
  const pool = told ? concrete : matched;
  const state: RestockObservation["availability"] = pool.some(
    (offer) => offer.availability === "available",
  )
    ? "available"
    : pool.some((offer) => offer.availability === "unavailable")
      ? "unavailable"
      : "unknown";
  const inState = pool.filter((item) => item.availability === state);
  const single = concrete.length ? concrete : matched;
  const mixed =
    single.some((item) => item.special) && !single.every((item) => item.special === "used");
  const lowest = currency
    ? lowestOffer(
        // Another option's price never counts: a sold-out one's, or an aggregate's for this variant.
        // Nor does one set aside, which an aggregate may sum up too.
        (told ? inState : pool).filter(
          (item) => !(mixed && (item.special || item.aggregate)) && !(variant && item.aggregate),
        ),
        currency,
      )
    : undefined;
  const offer = currency ? lowest : (inState[0] ?? pool[0]);
  const exact = variant ? pool.map((item) => exactLabel(item, variant)).find(Boolean) : undefined;
  const option = lowest?.name === facts.name ? undefined : lowest?.name;
  return {
    availability: state,
    productName: facts.name,
    variant: variant ? (exact ?? variant) : option,
    price: offer?.price,
    amount: currency ? readWatchPrice(offer?.price) : undefined,
    seller: offer?.seller ?? facts.seller,
  };
}

/**
 * The offer with the lowest price in `currency`, one that names a single item before an aggregate of
 * them. With none, one that says why: a price in another currency, or one that does not read.
 */
function lowestOffer(offers: Offer[], currency: WatchPrice["currency"]): Offer | undefined {
  const priced = offers.flatMap((offer) => {
    const amount = readWatchPrice(offer.price);
    return amount ? [{ offer, amount }] : [];
  });
  const [lowest] = priced
    .filter(({ amount }) => amount.currency === currency)
    .sort(
      (a, b) =>
        Number(a.offer.aggregate ?? false) - Number(b.offer.aggregate ?? false) ||
        a.amount.amount - b.amount.amount,
    );
  return (lowest ?? priced[0])?.offer ?? offers.find((offer) => offer.price) ?? offers[0];
}

/**
 * The offers at the watched address's query, such as `?variant=blue`, else all of them. With `loose`,
 * for a price, the address may hold more, such as a tracking value: the offers naming most of it win.
 */
function offersAt(
  facts: ProductFacts,
  queries: ReadonlySet<string>,
  base: string | undefined,
  loose: boolean,
) {
  if (!queries.size) return facts.offers;
  const at = facts.offers.filter((offer) => offer.url && queries.has(queryKey(offer.url, base)));
  if (at.length || !loose || !base) return at.length ? at : facts.offers;
  const named = facts.offers.map((offer) => (offer.url ? queryWithin(offer.url, base) : 0));
  const most = Math.max(...named);
  return facts.offers.filter((_, index) => named[index] === most);
}

const LIMITS = { productName: 200, variant: RESTOCK_VARIANT_MAX, price: 80, seller: 120 } as const;

/** One line of text per field, within the stored bounds, and no field the page left empty. */
function clean(observation: RestockObservation): RestockObservation {
  const result: RestockObservation = { availability: observation.availability };
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const value = flatProductText(observation[key]);
    if (value) result[key] = value.slice(0, LIMITS[key]).trim();
  }
  if (observation.amount) result.amount = observation.amount;
  return result;
}
