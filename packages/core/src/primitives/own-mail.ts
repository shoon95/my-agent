import { normalizedHttpUrl, urlSite } from "./egress.js";

const OUTLOOK_PAGES = /^\/(mail(\/\d+)?(\/[\w-]+(\/id\/[^/]+)?)?\/?)?$/i;
/**
 * Web mailboxes, each with the pages that show or search mail. What such an address holds reaches
 * only the mail service itself. A host may serve more, such as a calendar, which is not listed.
 */
const MAILBOX_PAGES = new Map([
  ["mail.google.com", /^\/(mail\/?(u\/[^/]+\/?)?)?$/i],
  ["mail.naver.com", /^\/(v2\/?((folders|read|search)(\/[\w-]+)*\/?)?)?$/i],
  ["mail.daum.net", /^\/(top\/?)?$/i],
  ["mail.kakao.com", /^\/(top\/?)?$/i],
  ["outlook.live.com", OUTLOOK_PAGES],
  ["outlook.office.com", OUTLOOK_PAGES],
  ["mail.yahoo.com", /^\/(d\/?((folders|search)(\/[^/]+)*\/?)?)?$/i],
]);
/** An address that fills in a new mail, or leads on to another site, is more than a look inside. */
const MORE_THAN_LOOKING = /compose|write|deeplink|\/new\b|view=cm|mailto:|\/\/|continue=|redirect/i;
/**
 * The only settings an address may carry and still be a look inside. Mail services take others
 * that start a new mail (Gmail's `tf=cm`, `to`, `body`) or act on one, so an unknown one is checked.
 */
const LOOKING_SETTINGS = new Set(["authuser", "hl", "ogbl", "pli", "tab", "q", "query", "keyword"]);
/** Gmail names its page after the `#`. Settings and drafts are pages too, and are not listed. */
const LOOKING_HASH =
  /^(#((inbox|search|all|sent|starred|snoozed|important|imp|label|category|spam|trash)([/?].*)?)?)?$/i;

function onlyLooks(url: URL): boolean {
  if (!LOOKING_HASH.test(url.hash)) return false;
  const inHash = url.hash.includes("?") ? url.hash.slice(url.hash.indexOf("?")) : "";
  return [url.search, inHash].every((part) =>
    [...new URLSearchParams(part).keys()].every((name) => LOOKING_SETTINGS.has(name)),
  );
}

/** Whether the URL only shows or searches a web mailbox, which hands nothing to anyone else. */
export function looksInMailbox(input: string): boolean {
  const href = normalizedHttpUrl(input);
  if (!href) return false;
  const url = new URL(href);
  if (
    url.protocol !== "https:" ||
    !MAILBOX_PAGES.get(url.host)?.test(url.pathname) ||
    url.username ||
    url.password
  )
    return false;
  if (!onlyLooks(url)) return false;
  let rest = url.href.slice(url.origin.length);
  try {
    // Twice, for what stands encoded within an encoded value.
    for (let times = 0; times < 2; times++) {
      if (MORE_THAN_LOOKING.test(rest)) return false;
      rest = decodeURIComponent(rest);
    }
  } catch {
    return false;
  }
  return !MORE_THAN_LOOKING.test(rest);
}

/** The sites of mail services whose addresses end in another domain. */
const MAIL_SITES: Record<string, string> = {
  "gmail.com": "google.com",
  "googlemail.com": "google.com",
  "hanmail.net": "daum.net",
  "outlook.com": "live.com",
  "hotmail.com": "live.com",
  "me.com": "icloud.com",
};

/**
 * The URL with `me` where it picks the owner's own account by its address, on the site that gave
 * them that address and so knows it. In any other place or on any other site the address stays.
 */
export function withoutOwnAccount(input: string, email: string): string {
  const own = email.trim().toLowerCase();
  const domain = own.split("@")[1];
  if (!domain || urlSite(input) !== (MAIL_SITES[domain] ?? domain)) return input;
  const isOwn = (value: string) => {
    try {
      return decodeURIComponent(value).toLowerCase() === own;
    } catch {
      return false;
    }
  };
  // Only where the service reads which account to use: `/u/` in the path, and its own settings.
  // The same text inside a form's answer is something being sent, which the reviewer must see.
  const [, path = "", query = "", hash = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(input) ?? [];
  return (
    path.replace(/(\/u\/)([^/]+)/i, (whole, before: string, value: string) =>
      isOwn(value) ? `${before}me` : whole,
    ) +
    query.replace(
      /((?:^\?|&)(?:authuser|login_hint)=)([^&]+)/gi,
      (whole, before: string, value: string) => (isOwn(value) ? `${before}me` : whole),
    ) +
    hash
  );
}
