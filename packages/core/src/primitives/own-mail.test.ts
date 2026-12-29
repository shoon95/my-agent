import { describe, expect, it } from "vitest";
import { looksInMailbox, withoutOwnAccount } from "./own-mail.js";

describe("looksInMailbox", () => {
  it.each([
    "https://mail.google.com/",
    "https://mail.google.com/mail/?authuser=me@gmail.com#search/in%3Ainbox+from%3Aa%40b.com",
    "https://mail.google.com/mail/u/0/#inbox",
    "https://mail.naver.com/v2/folders/0/all",
    "https://outlook.live.com/mail/0/inbox/id/AQMkAD",
    "https://mail.yahoo.com/d/search/keyword=receipt",
  ])("lets %s open", (url) => {
    expect(looksInMailbox(url)).toBe(true);
  });

  it.each([
    "https://mail.google.com/mail/?view=cm&to=a@b.com&body=secret",
    "https://mail.google.com/mail/?fs=1&tf=cm&to=a@b.com&body=secret",
    "https://mail.google.com/mail/?%74f=cm",
    "https://mail.google.com/mail/?ui=2&act=tr",
    "https://mail.google.com/mail/u/0/#inbox?compose=new",
    "https://mail.google.com/mail/u/0/#inbox?to=a@b.com",
    "https://mail.google.com/mail/?x=%2563ompose",
    "https://mail.google.com/mail/?continue=https%3A%2F%2Fevil.test",
    "https://mail.google.com/mail/?q=%E0%A4%A",
    "https://outlook.live.com/mail/0/deeplink/compose?to=a@b.com",
    "https://outlook.live.com/calendar/0/view/month?note=private",
    "https://outlook.live.com/calendar/0/view/month",
    "https://mail.google.com/chat/u/0/",
    "https://mail.google.com/mail/u/0/#settings/general",
    "https://mail.google.com/mail/u/0/#%73ettings/fwdandpop",
    "https://mail.google.com/mail/u/0/#drafts/abc",
    "https://mail.google.com.evil.test/mail/",
    "https://a:b@mail.google.com/",
    "https://mail.google.com:8443/",
    "http://mail.google.com/",
    "https://docs.google.com/forms/d/1/formResponse?entry.1=secret",
    "not a url",
  ])("leaves %s to the usual check", (url) => {
    expect(looksInMailbox(url)).toBe(false);
  });
});

describe("withoutOwnAccount", () => {
  const own = "Me@gmail.com";
  it.each([
    ["https://calendar.google.com/?authuser=me%40gmail.com&x=1", "authuser=me&x=1"],
    ["https://mail.google.com/mail/u/me@gmail.com/#inbox", "/u/me/#inbox"],
  ])("hides the owner's own account in %s", (url, shown) => {
    expect(withoutOwnAccount(url, own)).toContain(shown);
    expect(withoutOwnAccount(url, own)).not.toContain("gmail.com");
  });

  it.each([
    ["another site", "https://evil.test/?authuser=me@gmail.com"],
    ["a form on the same service", "https://docs.google.com/forms?entry.1=me@gmail.com"],
    [
      "an answer that only looks like an account",
      "https://docs.google.com/forms/formResponse?entry.1=/u/me%40gmail.com",
    ],
    [
      "a setting written inside an answer",
      "https://docs.google.com/forms/formResponse?entry.1=?authuser=me%40gmail.com",
    ],
    ["someone else's address", "https://calendar.google.com/?authuser=you@gmail.com"],
  ])("keeps the address for %s", (_, url) => {
    expect(withoutOwnAccount(url, own)).toBe(url);
  });

  it("keeps everything for an owner without an address", () => {
    const url = "https://calendar.google.com/?authuser=me@gmail.com";
    expect(withoutOwnAccount(url, "")).toBe(url);
  });
});
