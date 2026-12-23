import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { i18n } from "@lingui/core";
import type { MessageBlock } from "@rakazo/contracts";
import { CARD_PHRASES, joinWords, say } from "@rakazo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messages as ko } from "../../locales/ko/messages.po";
import { settledAskTitle, wordAsk } from "./approval-card.js";

type Ask = Extract<MessageBlock, { kind: "ask" }>;
const phrases = Object.entries(CARD_PHRASES) as [keyof typeof CARD_PHRASES, string][];
/** Dates and times are written by the engine, so the catalogs hold no words for them. */
const worded = phrases.filter(([phrase]) => !["day", "days", "moment", "span"].includes(phrase));
const localesDir = fileURLToPath(new URL("../../locales/", import.meta.url));

/** The meaning asked for of a word that has several, such as `To`. */
const meanings: Partial<Record<keyof typeof CARD_PHRASES, string>> = {
  to: "recipient",
  text: "email",
};

const korean = () => {
  i18n.load("ko", ko);
  i18n.activate("ko");
};
afterEach(() => {
  i18n.activate("en");
  vi.unstubAllEnvs();
});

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
    const { text, marks } = say(phrase, "{0}", "{1}", "{2}");
    expect(text).toBe(english);
    expect(wordAsk({ kind: "ask", text, words: { text: marks } }).text).toBe(english);
  });

  it.each(readdirSync(localesDir))("has every phrase with its values in %s", (locale) => {
    const entries = readFileSync(`${localesDir}${locale}/messages.po`, "utf8").split("\n\n");
    for (const [phrase, english] of worded) {
      const meaning = meanings[phrase];
      const id = `msgid ${JSON.stringify(english)}\n`;
      const entry = entries.find((text) =>
        meaning
          ? text.includes(`\nmsgctxt "${meaning}"\n${id}`)
          : text.includes(`\n${id}`) && !text.includes("\nmsgctxt "),
      );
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

  const shown = (phrase: keyof typeof CARD_PHRASES, values: string[], locale?: string) => {
    const { text, marks } = say(phrase, ...values);
    return wordAsk({ kind: "ask", text, words: { text: marks } }, locale).text;
  };
  const seoul = "Asia/Seoul";
  const newYork = "America/New_York";

  it("says who an email goes to, not when a range of dates ends", () => {
    korean();
    const labels = ["to", "cc", "bcc", "subject", "text", "body"] as const;
    expect(labels.map((label) => shown(label, []))).toEqual([
      ...["받는 사람", "참조", "숨은 참조"],
      ...["제목", "본문", "본문"],
    ]);
    expect([
      shown("sendEmail", ["a@example.test"]),
      shown("fetch", ["example.test"]),
      shown("updateRoutine", ["장보기"]),
    ]).toEqual([
      "“a@example.test”에게 메일을 보낼까요?",
      "“example.test” 사이트에 접속할까요?",
      "“장보기” 자동 실행을 바꿀까요?",
    ]);
  });

  // "ROK" is another name of Seoul's zone.
  it.each<[Parameters<typeof shown>[0], string[], string]>([
    ["day", ["2026-12-24", "ROK"], "2026년 12월 24일 목요일 · 종일"],
    [
      "days",
      ["2026-12-30", "2027-01-02", seoul],
      "2026년 12월 30일 수요일 – 2027년 1월 2일 토요일 · 종일",
    ],
    ["day", ["2026-12-24", newYork], "2026년 12월 24일 목요일 · 종일 (America/New_York)"],
    [
      "span",
      ["2026-12-28T01:00:00Z", "2026-12-28T11:30:00+09:00", "ROK"],
      "2026년 12월 28일 월요일 오전 10:00 – 오전 11:30",
    ],
    [
      "span",
      ["2026-12-31T13:00:00Z", "2026-12-31T15:00:00Z", seoul],
      "2026년 12월 31일 목요일 오후 10:00 – 2027년 1월 1일 금요일 오전 12:00",
    ],
    [
      "span",
      ["2026-12-28T01:00:00Z", "2026-12-28T02:00:00Z", newYork],
      "2026년 12월 28일 월요일 오전 10:00 – 오전 11:00 (America/New_York: 2026년 12월 27일 일요일 오후 8:00 – 오후 9:00)",
    ],
    // The hour a clock repeats.
    [
      "span",
      ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z", newYork],
      "2026년 11월 1일 일요일 오후 2:30 – 오후 3:30 (America/New_York: 2026년 11월 1일 일요일 오전 1:30 GMT-4 – 오전 1:30 GMT-5)",
    ],
    ["moment", ["2026-12-24T00:00:05Z", seoul], "2026년 12월 24일 목요일 오전 9:00:05"],
    ["moment", ["2026-12-24T00:00:05.5Z", seoul], "2026-12-24T00:00:05.5Z (Asia/Seoul)"],
    ["moment", ["2026-12-24T00:00:00Z", "Mars/Base"], "2026-12-24T00:00:00Z (Mars/Base)"],
  ])("writes %s %j in the device's time zone and the event's own", (phrase, values, text) => {
    vi.stubEnv("TZ", seoul);
    korean();
    expect(shown(phrase, values)).toBe(text);
  });

  it("shows a day as stored wherever the device is, and the clock it uses", () => {
    vi.stubEnv("TZ", "Pacific/Honolulu");
    korean();
    expect(shown("day", ["2026-12-24", seoul])).toBe("2026년 12월 24일 목요일 · 종일 (Asia/Seoul)");
    const time = ["2026-12-28T01:00:00Z", "Pacific/Honolulu"];
    expect(shown("moment", time, "ko-KR-u-hc-h23")).toBe("2026년 12월 27일 일요일 15:00");
  });
});
