import { normalizedHttpUrl, urlSite } from "./egress.js";

/** Web mailboxes. What a page address here holds reaches only the mail service itself. */
const MAILBOX_HOSTS = new Set([
  ...["mail.google.com", "mail.naver.com", "mail.daum.net", "mail.kakao.com"],
  ...["outlook.live.com", "outlook.office.com", "mail.yahoo.com"],
]);
/** An address that fills in a new mail, or leads on to another site, is more than a look inside. */
const MORE_THAN_LOOKING = /compose|write|\/new\b|view=cm|mailto:|\/\/|continue=|redirect/i;
/**
 * The only settings an address may carry and still be a look inside. Mail services take others
 * that start a new mail (Gmail's `tf=cm`, `to`, `body`) or act on one, so an unknown one is checked.
 */
const LOOKING_SETTINGS = new Set(["authuser", "hl", "ogbl", "pli", "tab", "q", "query", "keyword"]);

function onlyLooks(url: URL): boolean {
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
  if (url.protocol !== "https:" || !MAILBOX_HOSTS.has(url.host) || url.username || url.password)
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
  return input.replace(
    /([?&](?:authuser|login_hint)=|\/u\/)([^&#/?]+)/gi,
    (whole, before: string, value: string) => {
      try {
        return decodeURIComponent(value).toLowerCase() === own ? `${before}me` : whole;
      } catch {
        return whole;
      }
    },
  );
}
