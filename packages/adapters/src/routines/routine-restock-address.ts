import { urlSite } from "@rakazo/core/egress";

/**
 * A page address as its site and path, so a host's www form or a query does not matter but
 * another site's page at the same path never matches.
 */
export function pageKey(url: string, base: string | undefined): string {
  try {
    const parsed = new URL(url, base);
    const site = urlSite(parsed.href);
    if (!site) return "";
    const path = parsed.pathname.toLowerCase();
    return `${site}${path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path}`;
  } catch {
    return "";
  }
}

const MAX_QUERY_URL = 4096;
const MAX_QUERY_PARAMS = 64;

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A page address with its query, sorted, for products that differ only by it; "" without one, or
 * for an address too long or with too many parameters to compare cheaply.
 */
export function queryKey(url: string, base: string | undefined): string {
  if (url.length > MAX_QUERY_URL) return "";
  try {
    const parsed = new URL(url, base);
    const entries = [...parsed.searchParams];
    if (entries.length > MAX_QUERY_PARAMS) return "";
    entries.sort(([a, x], [b, y]) => (a === b ? byCodeUnit(x, y) : byCodeUnit(a, b)));
    const key = pageKey(url, base);
    return entries.length && key ? `${key}?${new URLSearchParams(entries)}` : "";
  } catch {
    return "";
  }
}

/** How many values `url`'s query has when the page at `watched` has them all, else 0. */
export function queryWithin(url: string, watched: string): number {
  const [page, query] = queryKey(url, watched).split("?");
  const [at, own] = queryKey(watched, watched).split("?");
  const values = query?.split("&") ?? [];
  const held = new Set(own?.split("&"));
  return page === at && values.every((value) => held.has(value)) ? values.length : 0;
}

/**
 * The query that names the watched variant: the watched address's own, so a redirect or canonical
 * link to another variant never counts as it. Only an address with no query, such as a short
 * link, takes the others'.
 */
export function watchedQueries(urls: readonly string[], base: string | undefined): Set<string> {
  const own = urls[0] ? queryKey(urls[0], base) : "";
  return new Set(own ? [own] : urls.map((url) => queryKey(url, base)).filter(Boolean));
}
