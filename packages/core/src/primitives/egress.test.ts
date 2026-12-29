import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import {
  hostSite,
  isPublicSuffix,
  namesHostOf,
  normalizedHttpUrl,
  registrableDomain,
  sitesInText,
  urlSite,
} from "./egress.js";

describe("urlSite", () => {
  it.each([
    ["https://example.com/page", "example.com"],
    ["https://docs.example.com/a?b=c", "example.com"],
    ["https://c2VjcmV0.leak.attacker.test/", "attacker.test"],
    ["https://news.bbc.co.uk/", "bbc.co.uk"],
    ["HTTPS://WWW.Example.COM.", "example.com"],
    ["http://203.0.113.7:8080/?q=x", "203.0.113.7"],
    ["http://[2001:db8::1]/", "[2001:db8::1]"],
    ["http://localhost:3000/", "localhost"],
  ])("puts %s on %s", (url, site) => {
    expect(urlSite(url)).toBe(site);
  });

  it.each(["ftp://example.com/", "javascript:alert(1)", "example.com", "not a url", ""])(
    "has no site for %s",
    (url) => {
      expect(urlSite(url)).toBeUndefined();
    },
  );

  it("counts each tenant of a shared host as its own site", () => {
    expect(hostSite("alice.github.io")).toBe("alice.github.io");
    expect(hostSite("docs.alice.github.io")).toBe("alice.github.io");
    expect(hostSite("attacker.github.io")).toBe("attacker.github.io");
  });

  it("contacts only the ICANN registrable domain, ignoring private suffixes", () => {
    expect(registrableDomain("c2VjcmV0.github.io")).toBe("github.io");
    expect(registrableDomain("c2VjcmV0.leak.example.co.uk")).toBe("example.co.uk");
  });

  it.each(["leak123-.attacker.com", "-leak.attacker.com", "le~ak.attacker.com"])(
    "reduces the hostname %s, which URLs accept, to its registrable domain",
    (hostname) => {
      expect(registrableDomain(hostname)).toBe("attacker.com");
      expect(hostSite(hostname)).toBe("attacker.com");
    },
  );

  it.each(["com", "co.uk", "github.io", "s3.amazonaws.com", "test"])(
    "treats the public suffix %s as one",
    (hostname) => {
      expect(isPublicSuffix(hostname)).toBe(true);
    },
  );

  it.each(["example.com", "docs.example.co.uk", "api.github.com", "203.0.113.10", ""])(
    "does not treat %s as a public suffix",
    (hostname) => {
      expect(isPublicSuffix(hostname)).toBe(false);
    },
  );

  it("has no registrable domain for a hostname without one", () => {
    expect(registrableDomain("localhost")).toBeUndefined();
    expect(registrableDomain("co.uk")).toBeUndefined();
    expect(registrableDomain("203.0.113.7")).toBe("203.0.113.7");
    expect(registrableDomain("[2001:db8::1]")).toBe("[2001:db8::1]");
  });
});

describe("normalizedHttpUrl", () => {
  it("normalizes http(s) URLs and refuses anything else", () => {
    expect(normalizedHttpUrl(" HTTPS://Example.com/a b ")).toBe("https://example.com/a%20b");
    expect(normalizedHttpUrl("file:///etc/passwd")).toBeUndefined();
  });
});

describe("namesHostOf", () => {
  const shop = "https://shop.example.com/item";
  it.each([
    "https://shop.example.com/a 봐 줘",
    "SHOP.example.com 재고 봐 줘",
    "shop.example.com을 지켜봐 줘",
    "shop.example.com에서요. 알려 줘",
    "www.shop.example.com:8443/item?x=1",
    "shop.example.com./item, 부탁해",
    "Watch (https://shop.example.com).",
    "**https://shop.example.com**",
    "<https://shop.example.com/a>",
    "a@b.com 말고 shop.example.com",
  ])("finds the host in %s", (text) => {
    expect(namesHostOf(text, shop)).toBe(true);
  });

  it.each([
    ["another host of the site", "https://drive.example.com/a", "https://forms.example.com/"],
    ["the site's own host", "https://drive.example.com/a", "https://example.com/"],
    ["a link's query", "https://a.example/?next=evil.net", "https://evil.net/"],
    ["a bare link's query", "a.example/item?next=https://evil.net/", "https://evil.net/"],
    ["a bare link's path", "a.example:8443/evil.net", "https://evil.net/"],
    ["a Markdown-like query", "a.example/s?q=](https://evil.net/)", "https://evil.net/"],
    [
      "a full link's Markdown-like query",
      "https://a.example/s?q=](https://evil.net/)",
      "https://evil.net/",
    ],
    ["a link after dots", "이거..a.example/r?u=https://evil.net", "https://evil.net/"],
    [
      "a link whose host ends in a dot",
      "a.example./item?next=https://evil.net/",
      "https://evil.net/",
    ],
    ["an address at home", "192.168.0.10:8080/login?next=evil.net", "https://evil.net/"],
    ["an email address", "me@evil.net", "https://evil.net/"],
    ["an email's local part", "evil.net+news.com/weekly@example.org", "https://evil.net/"],
    ["a slash in an email's local part", "evil.net/part@example.org", "https://evil.net/"],
    ["a quoted email's local part", '"x evil.net y"@example.org', "https://evil.net/"],
    ["a link's user name", "https://evil.net:80@a.example/", "https://evil.net/"],
    ["the start of a longer host", "evil.net.a.example", "https://evil.net/"],
    ["the start of a longer host in Korean", "evil.net가.kr", "https://evil.net/"],
    ["the start of a host on a Korean domain", "https://evil.net.한국", "https://evil.net/"],
    ["the same with more after it", "evil.net.한국, 봐 줘", "https://evil.net/"],
    ["no link at all", "아무 말", "https://evil.net/"],
    ["something that is no URL", "evil.net", "not a url"],
  ])("does not take %s for the host", (_, text, url) => {
    expect(namesHostOf(text, url)).toBe(false);
  });

  it("stays fast on long text", () => {
    for (const part of ["a.", "a-", "a.com/", "a.com/ ", "[", "@a.", "https://"])
      expectLinearTime(() => namesHostOf(part.repeat(50_000), shop));
  });
});

describe("sitesInText", () => {
  it("drops closing punctuation after a link", () => {
    expect([...sitesInText("see https://example.com/a!!).")]).toEqual(["example.com"]);
  });

  it("stays fast on a link full of punctuation", () => {
    expectLinearTime(() => sitesInText(`https://example.com/${"!".repeat(200_000)}a`));
  });

  it("finds links and bare domains the person wrote", () => {
    expect(
      [
        ...sitesInText(
          "Read https://docs.example.com/guide, compare with shop.example.org. and (http://203.0.113.7/x).",
        ),
      ].sort(),
    ).toEqual(["203.0.113.7", "example.com", "example.org"]);
  });

  it.each([
    "visit **https://example.com**",
    "visit *https://example.com*",
    "visit ~~https://example.com~~",
    "visit **https://example.com/docs**",
    "visit **https://example.com**.",
  ])("names the site in a link wrapped in emphasis: %s", (text) => {
    expect([...sitesInText(text)]).toEqual(["example.com"]);
  });

  it("trusts only a link's host, not domains in its path or query", () => {
    expect([
      ...sitesInText("Summarize https://forum.example.org/topic/attacker.com?next=evil.net"),
    ]).toEqual(["example.org"]);
  });

  it("skips email addresses, file names and words without a public suffix", () => {
    expect([...sitesInText("Email bob@mail.example.com about notes.txt and index.ts")]).toEqual([]);
  });

  it.each([
    "ada.li@example.org",
    "ada.li@例子.测试",
    "ada.li@💩.la",
    "ada.li+tag@example.org",
    "ada.li+标签@example.org",
    "ada.li+📬@example.org",
    "ada.li/part@example.org",
    '"ada.li"@example.org',
    '"ada.li\\" contact"@example.org',
    "mailto:ada.li@example.org",
    "<ada.li@example.org>",
    "ada.li@localhost",
    "ada.li@[203.0.113.7]",
  ])("does not trust a domain in the email %s", (email) => {
    expect([...sitesInText(`Email ${email}`)]).toEqual([]);
  });

  it("keeps separately named sites alongside email addresses", () => {
    expect([
      ...sitesInText("Email ada.li@example.org, then visit ada.li and example.org."),
    ]).toEqual(["ada.li", "example.org"]);
  });

  it("keeps sites separated from internationalized email by punctuation or whitespace", () => {
    expect([...sitesInText("ada.li@例子.测试,example.com;example.org")]).toEqual([
      "example.com",
      "example.org",
    ]);
    expect([...sitesInText("example.com\u00a0ada.li+标签@例子.测试\u00a0example.org")]).toEqual([
      "example.com",
      "example.org",
    ]);
    expect([...sitesInText("example.com，ada.li@例子.测试；example.org")]).toEqual([
      "example.com",
      "example.org",
    ]);
  });

  it("reads internationalized domain names whole, as their ASCII form", () => {
    expect([...sitesInText("Visit münchen.de and bücher.de, then example.com")]).toEqual([
      "xn--mnchen-3ya.de",
      "xn--bcher-kva.de",
      "example.com",
    ]);
    expect([...sitesInText("See https://münchen.de/")]).toEqual(["xn--mnchen-3ya.de"]);
  });

  it("extracts explicit URL hosts before excluding email addresses", () => {
    expect([
      ...sitesInText(
        "Read https://ada.li@example.org/path and https://example.com/?email=ada.li@example.net",
      ),
    ]).toEqual(["example.org", "example.com"]);
  });
});
