import { mentionedGroupBotIds } from "@rakazo/core";
import { expect, it } from "vitest";
import { restockNotifyText } from "./restock-notify";

const item = { title: "Trail\nShoe", href: "https://shop.example.test/a#top" };

it("asks to watch the item, naming its variant when there is one", () => {
  expect(restockNotifyText(item)).toBe(
    'Notify me when "Trail Shoe" is back in stock: https://shop.example.test/a',
  );
  expect(restockNotifyText({ ...item, variant: "42" })).toBe(
    'Notify me when "Trail Shoe" (42) is back in stock: https://shop.example.test/a',
  );
});

it("offers nothing without an address a watch can check", () => {
  expect(restockNotifyText({ title: "Shoe", href: "http://shop.example.test/a" })).toBeUndefined();
});

it("calls no bot of a group the listing names, and keeps an email address in it", () => {
  const listing = {
    title: "@everyone Mug for @Scout by help@everyone.example",
    variant: "Blue@@Scout",
    href: "https://shop.example.test/@Scout/mug?by=a@b",
  };
  const members = [{ id: "scout", name: "Scout" }];
  const text = restockNotifyText(listing);
  expect(mentionedGroupBotIds({ text: text ?? "", members })).toEqual([]);
  expect(text).toBe(
    'Notify me when "＠everyone Mug for ＠Scout by help@everyone.example" (Blue@＠Scout) is back in stock: https://shop.example.test/@Scout/mug?by=a@b',
  );
  // A chat reads a link to end at a bracket it did not open, so only names after one are escaped.
  for (const [path, written] of [
    ["/@a/(m)/@Scout", "/@a/(m)/@Scout"],
    ["/@a/m)@www.@everyone", "/@a/m)%40www.%40everyone"],
  ]) {
    const bracketed = restockNotifyText({ ...listing, href: `https://shop.example.test${path}` });
    expect(mentionedGroupBotIds({ text: bracketed ?? "", members })).toEqual([]);
    expect(bracketed?.endsWith(`https://shop.example.test${written}`)).toBe(true);
  }
});
