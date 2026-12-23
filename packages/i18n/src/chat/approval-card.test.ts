import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { i18n } from "@lingui/core";
import type { MessageBlock } from "@rakazo/contracts";
import { CARD_PHRASES, joinWords, say } from "@rakazo/core";
import { afterEach, describe, expect, it } from "vitest";
import { messages as ko } from "../../locales/ko/messages.po";
import { settledAskTitle, wordAsk } from "./approval-card.js";

type Ask = Extract<MessageBlock, { kind: "ask" }>;
const phrases = Object.entries(CARD_PHRASES) as [keyof typeof CARD_PHRASES, string][];
const localesDir = fileURLToPath(new URL("../../locales/", import.meta.url));

const korean = () => {
  i18n.load("ko", ko);
  i18n.activate("ko");
};
afterEach(() => i18n.activate("en"));

const title = say("createSpace", "가족 여행");
const detail = joinWords([say("spaceApart"), joinWords([say("name"), ": 가족 여행"])], "\n");
const space: Ask = {
  kind: "ask",
  text: title.text,
  detail: detail.text,
  words: { text: title.marks, detail: detail.marks },
};
const app: Ask = {
  kind: "ask",
  text: "Allow Send email → Kim?",
  words: { text: say("allow", "Send email → Kim").marks },
};

describe("approval card phrases", () => {
  it.each(phrases)("words %s in English as the server writes it", (phrase, english) => {
    i18n.load("en", {});
    i18n.activate("en");
    const { text, marks } = say(phrase, "{0}");
    expect(text).toBe(english);
    expect(wordAsk({ kind: "ask", text, words: { text: marks } }).text).toBe(english);
  });

  it.each(readdirSync(localesDir))("has every phrase with its values in %s", (locale) => {
    const entries = readFileSync(`${localesDir}${locale}/messages.po`, "utf8").split("\n\n");
    for (const [phrase, english] of phrases) {
      const entry = entries.find((text) => text.includes(`\nmsgid ${JSON.stringify(english)}\n`));
      const translated = entry?.split("\nmsgstr ")[1];
      expect(translated, `${phrase} is not in ${locale}`).toMatch(/^"\S.*"$/);
      expect(translated?.match(/\{\w+\}/g), phrase).toEqual(english.match(/\{\w+\}/g));
    }
  });

  it("words a card in the app's language around the values as stored", () => {
    korean();
    expect(wordAsk(space)).toMatchObject({
      text: "“가족 여행” 스페이스를 만들까요?",
      detail:
        "이 스페이스의 봇, 그룹, 채팅, 파일, 기억, 연결한 앱은 다른 스페이스와 섞이지 않아요.\n이름: 가족 여행",
    });
    expect(wordAsk(app).text).toBe("“Send email → Kim” 실행을 허용할까요?");
    const { words: _, ...old } = space;
    expect(wordAsk(old)).toBe(old);
  });

  it("names an answered card's action, or repeats what a sentence of its own asked", () => {
    const titles = () => [space, app].map(settledAskTitle);
    expect(titles()).toEqual(["Create space “가족 여행”", "Send email → Kim"]);
    korean();
    expect(titles()).toEqual(["“가족 여행” 스페이스를 만들까요?", "Send email → Kim"]);
    expect(settledAskTitle({ ...space, words: undefined })).toBe("Create space “가족 여행”");
  });
});
