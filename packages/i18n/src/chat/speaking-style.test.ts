import { readdirSync } from "node:fs";
import { i18n } from "@lingui/core";
import { afterEach, expect, it } from "vitest";
import { speakingStyleChoices } from "./speaking-style.js";

// Test files share one `i18n`, so the next one starts in English again.
afterEach(() => i18n.activate("en"));

it("gives the same answer four ways in every language", async () => {
  const locales = readdirSync(new URL("../../locales", import.meta.url));
  expect(locales).toHaveLength(21);
  const english = new Set<string>();
  for (const locale of ["en", ...locales.filter((name) => name !== "en")]) {
    i18n.load(locale, (await import(`../../locales/${locale}/messages.po`)).messages);
    i18n.activate(locale);
    const examples = speakingStyleChoices().map(({ example }) => example);
    expect(new Set(examples).size, locale).toBe(4);
    for (const example of examples) {
      expect(example, locale).toMatch(/3|15/);
      expect(english.has(example), locale).toBe(false);
      if (locale === "en") english.add(example);
    }
  }
  i18n.activate("ko");
  expect(speakingStyleChoices().map(({ label, example }) => `${label}: ${example}`)).toEqual([
    "기본값: 지침과 대화에 맞춰 말해요. 예: 내일 오후 3시에 치과 예약이 있습니다. 한 시간 전에 알려 드릴까요?",
    "존댓말: 내일 오후 3시에 치과 예약이 있어요. 한 시간 전에 알려 드릴까요?",
    "반말: 내일 오후 3시에 치과 예약 있어. 한 시간 전에 알려 줄까?",
    "짧게: 내일 오후 3시 치과. 한 시간 전에 알릴까요?",
  ]);
}, 30_000);
