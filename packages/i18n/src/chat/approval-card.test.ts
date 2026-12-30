import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { i18n } from "@lingui/core";
import type { MessageBlock } from "@rakazo/contracts";
import { ThinkingLevelSchema } from "@rakazo/contracts";
import { actionName, CARD_PHRASES, explanation, joinWords, row, say } from "@rakazo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messages as ko } from "../../locales/ko/messages.po";
import {
  askRows,
  askSummary,
  chatPreview,
  detailLayout,
  settledAskTitle,
  showAllLabel,
  wordAsk,
  wordReply,
} from "./approval-card.js";

type Ask = Extract<MessageBlock, { kind: "ask" }>;
const phrases = Object.entries(CARD_PHRASES) as [keyof typeof CARD_PHRASES, string][];
/** The engine writes dates and times, and a level has the words of its menu. */
const dated = [
  ...["day", "days", "moment", "span", "oneDay", "someDays", "weekHours"],
  ...["phoneDay", "weekdays"],
];
/** Words of the routine screens, whose catalog names their values. */
const routines = ["cron", "chatMessage", "anyoneAt", "eventField", "interval"];
const unlisted = [...dated, ...routines, "thinkingLevel"];
const worded = phrases.filter(([phrase]) => !unlisted.includes(phrase));

/** How the catalogs name a phrase that counts. */
const counted: Partial<Record<keyof typeof CARD_PHRASES, string>> = {
  minutes: "{0, plural, one {# minute} other {# minutes}}",
  seconds: "{0, plural, one {# second} other {# seconds}}",
};
/** What the length of a timer takes besides minutes. */
const units = [
  "{0, plural, one {# hour} other {# hours}}",
  "{0, plural, one {# second} other {# seconds}}",
];
const localesDir = fileURLToPath(new URL("../../locales/", import.meta.url));

/** The meaning asked for of a word that has several, such as `To`. */
const meanings: Partial<Record<keyof typeof CARD_PHRASES, string>> = {
  to: "recipient",
  text: "email",
  emailTrigger: "routine trigger",
};

/** Questions that name a bot, a group, a note or what they delete. */
const named = [
  "archiveBot",
  "createNote",
  "delete",
  "changeSettings",
  "changeModel",
  "createGroup",
  "updateGroup",
  "updatePage",
  "askForTime",
  "scheduleFor",
  "createRoutine",
  ...["setRule", "removeRule", "childInstructions"],
];

/** Where a phrase holds the address of a site or an email. */
const sites: Partial<Record<keyof typeof CARD_PHRASES, string>> = {
  fetch: "{0}",
  paidRequest: "{0}",
  draftMail: "{0}",
  payOn: "{0}",
  sendOn: "{0}",
  payWith: "{1}",
  signIn: "{0}",
  codeFor: "{0}",
  typeOn: "{0}",
  openPage: "{0}",
  ...{ setRule: "{0}", removeRule: "{0}", secretRequest: "{0}", paidService: "{0}" },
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
  it("words a built-in tool and why it asks, apart from the values", () => {
    korean();
    const asked = say("allowTool", "Skill delete → notes");
    const why = joinWords([explanation(say("whySettings")), row("URL", "https://a.test")], "\n");
    const ask: Ask = {
      kind: "ask",
      text: asked.text,
      detail: why.text,
      words: { text: asked.marks, detail: why.marks },
    };
    expect(wordAsk(ask).text).toBe("“스킬 삭제: notes” 실행을 허용할까요?");
    expect(askRows(ask)).toEqual([
      { text: "이런 일은 먼저 물어보도록 설정되어 있어요.", explains: true },
      { name: "URL", text: "https://a.test", label: "URL" },
    ]);
  });

  it("lists a folded card by what it shows, without what its details hold", () => {
    korean();
    const detail = joinWords([explanation(row(say("to"), "Kim\nLee")), row("Command", "ls")], "\n");
    const ask: Ask = {
      kind: "ask",
      text: "?",
      detail: detail.text,
      words: { detail: detail.marks },
    };
    expect(askSummary({ ...ask, detailFolded: true })).toBe("받는 사람: Kim\n  Lee");
    expect(askSummary(ask)).toContain("ls");
  });

  it.each(phrases)("words %s in English as the server writes it", (phrase, english) => {
    i18n.load("en", {});
    i18n.activate("en");
    const { text, marks } = say(phrase, "{0}", "{1}", "{2}");
    expect(text).toBe(english);
    expect(wordAsk({ kind: "ask", text, words: { text: marks } }).text).toBe(english);
  });

  it.each(readdirSync(localesDir))("has every phrase with its values in %s", (locale) => {
    const entries = readFileSync(`${localesDir}${locale}/messages.po`, "utf8").split("\n\n");
    for (const unit of units)
      expect(entries.find((text) => text.includes(`\nmsgid "${unit}"\n`))).toMatch(
        /\nmsgstr "\{0, plural, .*#/,
      );
    for (const [phrase, english] of worded) {
      const meaning = meanings[phrase];
      const id = `msgid ${JSON.stringify(counted[phrase] ?? english)}\n`;
      const entry = entries.find((text) =>
        meaning
          ? text.includes(`\nmsgctxt "${meaning}"\n${id}`)
          : text.includes(`\n${id}`) && !text.includes("\nmsgctxt "),
      );
      const translated = entry?.split("\nmsgstr ")[1];
      expect(translated, `${phrase} is not in ${locale}`).toMatch(/^"\S.*"$/);
      const values = (text = "") => text.match(/\{\w+\}/g)?.sort();
      if (counted[phrase]) expect(translated, phrase).toMatch(/^"\{0, plural, .*#/);
      else expect(values(translated), phrase).toEqual(values(english));
      // English alone names a card before its site.
      if (phrase === "payWith" && locale !== "en") expect(translated).toMatch(/\{1\}.*\{0\}/);
      if (phrase === "signIn") expect(translated).toMatch(/\{0\}.*\{1\}/);
      // The number comes first, and a letter before the name, or a name in Arabic would turn the
      // question around. Questions that run right to left keep the number left to right.
      if (phrase === "call" && locale !== "en")
        expect(translated).toMatch(
          locale === "ar" || locale === "he"
            ? /\u2066\{1\}\u2069.*\{0\}/
            : /^(?=.*\{1\}.*\{0\}).*\p{L}.*\{0\}/u,
        );
      // A site that starts with a digit, such as 163.com, would read backwards there too.
      const site = sites[phrase];
      if (site && (locale === "ar" || locale === "he"))
        expect(translated).toContain(`\u2066${site}\u2069`);
      // Nor may such a name turn the question: a letter or a direction mark stands before it.
      if (named.includes(phrase)) expect(translated).toMatch(/[\p{L}\u200e].*\{0\}/u);
      if (phrase === "answerConnection") expect(translated).toMatch(/[\p{L}\u200e].*\{1\}/u);
    }
  });

  it("previews a card on one line in the app's language, and any other message as it is", () => {
    korean();
    const { text, marks } = say("allow", "Send email → weekly\\_report\n2");
    const chat = { preview: "Allow Send email → weekly_report 2?" };
    const card = { ...chat, previewCard: { text, words: marks } };
    expect(chatPreview(card)).toBe("“Send email → weekly_report 2” 실행을 허용할까요?");
    expect(chatPreview(chat)).toBe(chat.preview);
    // Words that this app does not know, or that the text does not say.
    for (const [from, name] of [
      [0, "fromTheFuture"],
      [1, "allow"],
    ] as const) {
      const words = [{ ...marks[0]!, say: name, at: [from, text.length] as [number, number] }];
      expect(chatPreview({ ...chat, previewCard: { text, words } })).toBe(chat.preview);
    }
    i18n.activate("en");
    expect(chatPreview(card)).toBe(chat.preview);
  });

  it("words the card a reply answers, also where the server kept the question as its quote", () => {
    korean();
    const { text, marks } = say("allow", "Send email → weekly\\_report");
    const replyPreview = { role: "bot" as const, text, card: { text, words: marks } };
    const worded = "“Send email → weekly_report” 실행을 허용할까요?";
    expect(wordReply({ replyPreview }).replyPreview?.text).toBe(worded);
    expect(wordReply({ replyPreview }).replyQuote).toBeUndefined();
    expect(wordReply({ replyQuote: text, replyPreview })).toMatchObject({
      replyQuote: worded,
      replyPreview: { text: worded },
    });
    // 이름은 카드가 보이는 그대로다. 마크다운처럼 생긴 글자도 지우지 않는다.
    const named = say("createSpace", "기획 [서울](2팀)  `a` <b> **c**");
    const card = { text: named.text, words: named.marks };
    const name = "“기획 [서울](2팀) `a` <b> **c**” 스페이스를 만들까요?";
    expect(wordReply({ replyPreview: { ...replyPreview, card } }).replyPreview?.text).toBe(name);
    expect(chatPreview({ preview: "", previewCard: card })).toBe(name);
    // 사람이 고른 글과, 카드가 아니거나 지워진 말에 단 답장은 그대로다.
    expect(wordReply({ replyQuote: "report", replyPreview }).replyQuote).toBe("report");
    for (const preview of [null, undefined, { role: "bot" as const, text }]) {
      const reply = { replyQuote: text, replyPreview: preview };
      expect(wordReply(reply)).toBe(reply);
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

  it("words an instruction change, whose stored card has no places for it", () => {
    korean();
    const instructionUpdate = { botId: "bot-1", before: "", after: "Draft only", reason: "Asked" };
    const card: Ask = {
      kind: "ask",
      text: "Update instructions?",
      detail: "+ Allow Delete email?",
    };
    expect(wordAsk({ ...card, instructionUpdate })).toMatchObject({
      text: "지침을 업데이트할까요?",
      detail: card.detail,
    });
    expect(wordAsk(card)).toBe(card);
  });

  it("names an answered card's action, or repeats what a sentence of its own asked", () => {
    const titles = () => [space, app].map((ask) => settledAskTitle(ask));
    expect(titles()).toEqual(["Create space “가족 여행”", "Send email → Kim"]);
    korean();
    expect(titles()).toEqual(["“가족 여행” 스페이스를 만들까요?", "Send email → Kim"]);
    expect(settledAskTitle({ ...space, words: undefined })).toBe("Create space “가족 여행”");
  });

  it("names or counts what a card does not show, the count first", () => {
    korean();
    const all = (parts: Parameters<typeof joinWords>[0], ask: Partial<Ask> = {}) => {
      const { text, marks } = joinWords(parts, "\n");
      const card = { kind: "ask" as const, text: "", detail: text, words: { detail: marks } };
      return showAllLabel(askRows({ ...card, ...ask }));
    };
    const [to, cc] = [row(say("to"), "a@example.test"), row(say("cc"), "+2 …")];
    expect(all([to])).toBe("모두 보기: 받는 사람");
    expect(all([to, to, cc])).toBe("모두 보기 (3): 받는 사람 (2), 참조");
    expect(all([to, to, "+21 …"])).toBe("모두 보기 (23): 받는 사람 (2)");
    const actions = [actionName("tools.notes.read"), actionName("tools.mail.deleteEveryMessage")];
    expect(all(actions)).toBe("모두 보기 (2): 도구");
    expect(all([...actions, to])).toBe("모두 보기 (3): 도구 (2), 받는 사람");
    const site = { site: "example.test" };
    expect(all(["It sends data.\nPOST https:example.test/?to=Kim"], site)).toBe("모두 보기: URL");
    expect(all(["GET https://example.test/", to, "…"], site)).toBe("모두 보기 (2): URL, 받는 사람");
    expect(all(["curl https://example.test/"], { detailFormat: "code" })).toBe(
      "모두 보기: 실행 명령",
    );
    expect(all(["Kim"])).toBe("모두 보기");
    // Text without a name counts, and a time has one.
    expect(all(["Outside content asked for this.", to])).toBe("모두 보기 (2): 받는 사람");
    const at = say("moment", "2027-01-05T09:00", "Asia/Seoul");
    for (const top of [at, joinWords([say("everyWeeks", "1"), say("repeatCount", "52")], " · ")])
      expect(all(["Outside content.", top, to])).toBe("모두 보기 (2): 시간, 받는 사람");
    const before = joinWords(["Outside content.", at, "Calendar: Home"], "\n");
    expect(all([before])).toBe("모두 보기");
    // Sentences under the values are one more, and an action named again is not.
    const warnings = [say("saysAi"), say("hangsUp", "10")];
    expect(all([to, ...warnings])).toBe("모두 보기 (2): 받는 사람, 세부 정보");
    expect(all([actionName("Send"), to, "Send", cc])).toBe("모두 보기 (3): 도구, 받는 사람, 참조");
    // Only the card's own last line counts what it leaves out.
    expect(all([to, actionName("+99 …")])).toBe("모두 보기 (2): 받는 사람, 도구");
    expect(all(["x\n+500 …\ny"], { detailFormat: "code" })).toBe("모두 보기: 실행 명령");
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
      "“example.test” 사이트를 읽어 볼까요?",
      "“장보기” 자동 실행을 바꿀까요?",
    ]);
  });

  it("asks about a payment and a command, naming the site before a card's title", () => {
    korean();
    expect([
      shown("payOn", ["shop.example.test"]),
      shown("payHere", []),
      shown("payWith", ["Visa ·· 4242", "shop.example.test"]),
      shown("runOnComputer", []),
      shown("useApp", ["메모"]),
      shown("runShell", []),
    ]).toEqual([
      "“shop.example.test” 사이트에서 결제할까요?",
      "이 페이지에서 결제할까요?",
      "“shop.example.test” 사이트에서 “Visa ·· 4242” 카드로 결제할까요?",
      "내 컴퓨터에서 명령을 실행할까요?",
      "내 컴퓨터에서 “메모” 앱을 사용할까요?",
      "봇이 자기 컴퓨터에서 명령을 실행할까요?",
    ]);
  });

  it("asks what a built-in tool makes, sends or forgets, and says yes or no", () => {
    korean();
    expect([
      shown("generateImage", []),
      shown("generateVideo", []),
      shown("checkVideo", []),
      shown("createNote", ["장보기"]),
      shown("sendMacMessage", []),
      shown("forgetMemory", []),
      shown("paidRequest", ["example.test"]),
      shown("draftMail", ["a@example.test"]),
      shown("claimEmail", []),
      shown("sendFeedback", []),
      shown("deleteEmail", []),
      shown("forGood", []),
    ]).toEqual([
      "이미지를 만들까요?",
      "동영상을 만들까요?",
      "동영상이 얼마나 됐는지 확인할까요?",
      "\u200e“장보기” 메모를 만들까요?",
      "Mac의 메시지 앱에서 내 이름으로 보낼까요?",
      "이 기억을 지울까요?",
      "“example.test” 사이트에 유료 요청을 보낼까요?",
      "Mac의 메일 앱에 “a@example.test”에게 보낼 초안을 만들까요?",
      "이 봇의 메일 주소를 만들까요?",
      "피드백 보내기",
      "봇이 받은 메일을 지울까요?",
      "되돌릴 수 없습니다.",
    ]);
    const kinds = ["emailTrigger", "memoryDocument", "secret", "skill", "mcpServer"] as const;
    expect([...kinds, "bug", "feedback"].map((kind) => shown(kind as never, []))).toEqual([
      ...["이메일", "공유 기억", "시크릿", "스킬", "MCP 서버", "버그", "피드백"],
    ]);
    const { text, marks } = joinWords(
      [
        say("seconds", "1"),
        row(say("description"), "바다"),
        row(say("attachment"), say("yes")),
        row(say("image"), "a.png"),
        row(say("title"), say("no")),
        row(say("reply"), "mail-1"),
        row(say("reason"), "옛 주소"),
        row(say("kind"), say("skill")),
      ],
      "\n",
    );
    const card: Ask = { kind: "ask", text: "", detail: text, words: { detail: marks } };
    expect(askRows(card).map(({ name = "", text }) => `${name}: ${text}`)).toEqual([
      // The macro's stand-in in tests counts in English alone.
      ...[": 1 second", "설명: 바다", "첨부 파일: 예", "이미지: a.png"],
      ...["제목: 아니요", "답장: mail-1", "사유: 옛 주소", "종류: 스킬"],
    ]);
  });

  it("says who sees a shared page and what changes, and each step on the person's screen", () => {
    korean();
    expect(shown("updatePage", ["여행"])).toBe("\u200e“여행” 공유 페이지를 바꿀까요?");
    expect(shown("whoOpens", [])).toBe("이 페이지를 열 수 있는 사람");
    const steps = ["click", "typeText", "change", "pressKey", "scroll", "menuBar", "wait"] as const;
    expect(steps.map((step) => shown(step, [])).join(", ")).toBe(
      "누르기, 글 입력, 변경, 키 누르기, 넘기기, 메뉴 막대, 기다리기",
    );
    // The macro's stand-in counts in English, so a spare zero tells its words from the stored text.
    expect(shown("seconds", ["00"])).toBe("0 seconds");
    const { text, marks } = row(joinWords([say("typeText"), " [5]"]), '"Click: [3]"');
    const card: Ask = { kind: "ask", text: "", detail: text, words: { detail: marks } };
    expect(askRows(card)).toMatchObject([{ name: "글 입력 [5]", text: '"Click: [3]"' }]);
  });

  it("says what a screenshot shows, that a bot is kept, and where details go", () => {
    korean();
    expect([
      shown("shareScreen", []),
      shown("archiveBot", ["요리 도우미"]),
      shown("typeOn", ["example.test"]),
      shown("typeHere", []),
      shown("callsKorea", []),
      shown("nationwide", []),
    ]).toEqual([
      "봇 컴퓨터의 전체 화면을 찍어 이 대화에 올릴까요?",
      "\u200e“요리 도우미” 봇을 지우지 않고 보관할까요?",
      "“example.test” 사이트에 이 내용을 입력할까요?",
      "이 페이지에 이 내용을 입력할까요?",
      "한국으로 거는 전화예요. 국제 전화 요금이 나올 수 있어요.",
      "이런 전국 대표 번호는 해외에서 걸면 연결되지 않을 수 있어요.",
    ]);
  });

  it("says whom a call reaches, what for, what it may share and how it goes", () => {
    korean();
    const { text, marks } = joinWords(
      [
        row(say("goal"), "예약을 금요일로 옮긴다"),
        row(say("language"), "Korean"),
        row(say("mayShare", "이름"), "김민지"),
        ...[say("saysAi"), say("hangsUp", "60"), say("newNumber")],
      ],
      "\n",
    );
    const title = say("call", "김치과", "(415) 555-0100");
    const words = { text: title.marks, detail: marks };
    const call: Ask = { kind: "ask", text: title.text, detail: text, words };
    const asked = "(415) 555-0100 번호로 “김치과”에 전화할까요?";
    expect([wordAsk(call).text, settledAskTitle(call)]).toEqual([asked, asked]);
    expect(askRows(call).map(({ name, text }) => [name, text])).toEqual([
      ["용건", "예약을 금요일로 옮긴다"],
      ["언어", "Korean"],
      ["알려 줘도 되는 이름", "김민지"],
      [
        undefined,
        "AI 비서가 대신 전화한다고 밝혀요. 통화 내용은 글로 남아요.\n길어도 60분이 지나면 끊어요.\n통화에 쓸 전화번호를 새로 만들어요.",
      ],
    ]);
  });

  it("names each setting of another bot, and what it becomes", () => {
    korean();
    expect(shown("changeSettings", ["여행 봇"])).toBe("\u200e“여행 봇” 봇의 설정을 바꿀까요?");
    const settings: [ReturnType<typeof row>, string][] = [
      // What a person wrote stays, even where it reads like a phrase.
      [row(say("seenByBots"), "On"), "다른 봇이 이 봇을 보는 방식: On"],
      [row(say("notifies"), say("on")), "이 봇이 작업을 마치거나 입력이 필요할 때 알림 받기: 켜짐"],
      [row(say("checksDaily"), say("off")), "미완료 작업 매일 확인: 꺼짐"],
      [row(say("avatar"), "#8B5CF6"), "아바타: #8B5CF6"],
      [row(say("readsAloud"), say("on")), "답변을 자동으로 읽기: 켜짐"],
      [row(say("voice"), say("accountVoice")), "음성: 계정 기본값"],
      [row(say("shortTexts"), say("off")), "짧은 메시지로 답장: 꺼짐"],
      [row(say("teamChats"), say("everyMessage")), "팀 채팅에서 읽는 메시지: 모든 메시지"],
      [row(say("teamChats"), say("mentionsOnly")), "팀 채팅에서 읽는 메시지: 멘션만"],
      [row(say("memory"), say("sharedMemory")), "기억: 함께 사용"],
      [row(say("memory"), say("ownMemory")), "기억: 이 봇만 사용"],
      [row(say("disablesTools"), "web_search"), "도구 비활성화: web_search"],
      [row(say("computer"), say("ownComputer")), "컴퓨터: 전용 컴퓨터"],
      [row(say("computer"), say("teamComputer")), "컴퓨터: 팀 컴퓨터"],
      [row(say("teamChatRules"), "짧게"), "팀 채팅 규칙: 짧게"],
    ];
    for (const [{ text, marks }, korean] of settings) {
      const [line] = askRows({ kind: "ask", text: "", detail: text, words: { detail: marks } });
      expect(`${line?.name}: ${line?.text}`).toBe(korean);
    }
  });

  it("says which model a bot gets, and who joins and leaves a group", () => {
    korean();
    expect([
      shown("changeModel", ["여행 봇"]),
      shown("createGroup", ["가족"]),
      shown("updateGroup", ["가족"]),
    ]).toEqual([
      "\u200e“여행 봇” 봇의 모델을 바꿀까요?",
      "\u200e“가족” 그룹을 만들까요?",
      "\u200e“가족” 그룹을 바꿀까요?",
    ]);
    const { text, marks } = joinWords(
      [
        row(say("model"), joinWords([say("defaultModel"), " → ", "Default model"])),
        row(say("thinking"), say("default")),
        ...ThinkingLevelSchema.options.map((level) =>
          row(say("thinking"), say("thinkingLevel", level)),
        ),
        row(say("thinking"), say("thinkingLevel", "ultra")),
        row(say("members"), "Kim, Lee"),
        row(say("addsBots"), "Kim"),
        row(say("removesBots"), "Lee"),
      ],
      "\n",
    );
    const rows = askRows({ kind: "ask", text: "", detail: text, words: { detail: marks } });
    expect(rows.map(({ name, text }) => `${name}: ${text}`)).toEqual([
      "모델: 기본 모델 → Default model",
      "생각 깊이: 기본값",
      // The words of the settings screens. A level that this app does not know stays as stored.
      ...["꺼짐", "최소", "낮음", "보통", "높음", "매우 높음", "최대", "ultra"].map(
        (level) => `생각 깊이: ${level}`,
      ),
      "멤버: Kim, Lee",
      "그룹에 추가: Kim",
      "그룹에서 제거: Lee",
    ]);
  });

  it("asks a person for a time in the words of that screen, warnings first", () => {
    vi.stubEnv("TZ", seoul);
    korean();
    expect(shown("askForTime", ["비"])).toBe("\u200e“비” 님에게 함께 만날 시간을 물어볼까요?");
    const { text, marks } = joinWords(
      [
        ...[say("tellsSchedule"), say("seesFreeTimes"), say("tellsDecline")],
        row(say("date"), say("oneDay", "Mon 2026-12-28", newYork)),
        row(say("meetingLength"), "1"),
        row(
          say("shownHours"),
          joinWords([say("weekHours", "Mon, Wed", "09:00", "18:30"), " (America/New_York)"]),
        ),
      ],
      "\n",
    );
    const rows = askRows({ kind: "ask", text: "", detail: text, words: { detail: marks } });
    expect(rows.map(({ name, text }) => (name ? `${name}: ${text}` : text))).toEqual([
      "찾는 시간이 적어서 상대가 그때 내 일정을 절반 넘게 짐작할 수 있어요.\n상대에게 내 달력의 빈 시간이 몇 개 보일 수 있어요.\n이틀 안에 이 사람의 부탁을 거절했다면, 상대가 거절한 것을 알 수 있어요.",
      "날짜: 2026년 12월 28일 월요일 (America/New_York)",
      "약속 길이: 1",
      "보여 주는 요일과 시간: 월, 수 오전 9:00 – 오후 6:30 (America/New_York)",
    ]);
    // What the other person gets to know is what a card never folds away.
    expect(rows.map(({ notice }) => notice)).toEqual([true, undefined, undefined, undefined]);
    const [calendar] = askRows({ ...space, detail: `${detail.text}\nMore` });
    expect(calendar).toEqual({ text: expect.any(String), sentence: true, label: "" });
  });

  it("says what a saved rule does, where and until when, and what the bot says about it", () => {
    korean();
    const set = (rule: string) => shown("setRule", ["Shell", rule]);
    expect([
      ...["Always allow", "Always ask", "Block"].map(set),
      shown("removeRule", ["Shell"]),
    ]).toEqual([
      "\u200e“Shell”에 “항상 허용” 규칙을 적용할까요?",
      "\u200e“Shell”에 “항상 묻기” 규칙을 적용할까요?",
      "\u200e“Shell”에 “차단” 규칙을 적용할까요?",
      "\u200e“Shell” 규칙을 지울까요?",
    ]);
    // A rule that this app does not know stays as stored.
    expect(set("Pause")).toBe("Set “Shell” to “Pause”?");
    const now = [say("alwaysAllow"), say("alwaysAsk"), say("blocked"), say("none")];
    const bot = joinWords([say("reason"), " (", say("bot"), ")"]);
    const { text, marks } = joinWords(
      [
        ...[say("spaceRule"), say("siteAllowed")],
        ...now.map((rule) => row(say("current"), rule)),
        row(bot, "“Blocked”"),
      ],
      "\n",
    );
    const rows = askRows({ kind: "ask", text: "", detail: text, words: { detail: marks } });
    expect(rows.map(({ name, text }) => (name ? `${name}: ${text}` : text))).toEqual([
      "이 스페이스에 있는 내 봇에 적용돼요. 설정 → 승인에서 바꿀 때까지 계속돼요.\n이 규칙은 사이트 접속, 유료 요청, 브라우저로 여는 페이지의 검토에 적용돼요. 이 사이트를 지켜보는 자동 실행은 계속 물어봐요.",
      ...["현재: 항상 허용", "현재: 항상 묻기", "현재: 차단됨", "현재: 없음"],
      "사유 (봇): “Blocked”",
    ]);
    // How far a rule goes is what a card never folds away.
    expect(rows.map(({ notice }) => notice === true).indexOf(false)).toBe(1);
  });

  it("asks what the other built-in tools do, in the words of the screens they work on", () => {
    korean();
    expect([
      shown("answerConnection", ["Approve", "Mina"]),
      shown("answerConnection", ["Decline", "Mina"]),
      shown("childInstructions", ["하루"]),
      shown("secretRequest", ["example.test", "SHOP_KEY"]),
      shown("paidService", ["flights", "$0.05"]),
    ]).toEqual([
      "\u200e“Mina”의 연결 요청에 “승인”이라고 답할까요?",
      "\u200e“Mina”의 연결 요청에 “거절”이라고 답할까요?",
      "\u200e“하루” 봇의 지침을 바꿀까요?",
      "“example.test” 사이트에 시크릿 “SHOP_KEY”을(를) 써서 요청을 보낼까요?",
      "유료 서비스 “flights”을(를) 최대 $0.05까지 쓸까요?",
    ]);
    const names = [
      ...["Attach file", "Save memory", "Schedule create", "Message bot", "Ticket create → A → B"],
      ...["Cloud agent launch", "Cloud agent reply", "Cloud agent cancel"],
      "Skill create",
    ];
    expect(names.map((name) => shown("allowOwn", [name]))).toEqual(
      [
        ...["파일 첨부", "기억: 저장", "자동 실행 만들기", "메시지", "새 작업: A → B"],
        ...["클라우드 에이전트: 시작", "클라우드 에이전트: 답장", "클라우드 에이전트: 중지"],
        "새 스킬",
      ].map((name) => `“${name}” 실행을 허용할까요?`),
    );
    // An answered card says the same, and a name this app does not know stays as stored.
    const { text, marks } = say("allowOwn", "Attach file");
    const attached: Ask = { kind: "ask", text, words: { text: marks } };
    expect(settledAskTitle(attached)).toBe("“파일 첨부” 실행을 허용할까요?");
    expect(shown("allowOwn", ["Constructor"])).toBe("Allow Constructor?");
    expect(shown("answerConnection", ["Block", "Mina"])).toBe("Block connection with “Mina”?");
    expect(shown("interval", ["30", "minutes"])).toBe("매 30 분");
    expect(shown("interval", ["2", "weeks"])).toBe("Every 2 weeks");
    const labels = [
      ...(["category", "file", "input", "message", "pullRequest", "routine", "timeZone"] as const),
      ...(["runAt", "inChat", "starts", "owner", "low", "normal", "high", "urgent"] as const),
    ];
    expect(labels.map((label) => shown(label, [])).join()).toBe(
      "카테고리,파일,입력,메시지,풀 리퀘스트,자동 실행,시간대,실행 시간,이 채팅에서,시작,소유자,낮음,보통,높음,긴급",
    );
  });

  it("sets, starts and shows the alarms and timers of the phone", () => {
    korean();
    expect([shown("openAlarms", []), shown("openTimers", []), shown("clockApp", [])]).toEqual([
      "휴대전화의 알람 목록을 열까요?",
      "휴대전화의 타이머 목록을 열까요?",
      "봇은 알람과 타이머를 바꾸거나 지울 수 없어요. 시계 앱에서 직접 할 수 있어요.",
    ]);
    const { text, marks } = joinWords(
      [
        row(say("date"), say("phoneDay", "Fri 2026-12-25")),
        row(say("repeats"), say("weekdays", "Mon, Wed")),
        row(say("label"), "Mon, Wed"),
      ],
      "\n",
    );
    const rows = askRows({ kind: "ask", text: "", detail: text, words: { detail: marks } });
    expect(rows.map(({ name, text }) => `${name}: ${text}`)).toEqual([
      "날짜: 2026년 12월 25일 금요일",
      "반복: 월, 수",
      "레이블: Mon, Wed",
    ]);
    // An answered card names the time on the same clock as the card that asked.
    const { text: asked, marks: words } = say("setAlarm", "19:30");
    const alarm: Ask = { kind: "ask", text: asked, words: { text: words } };
    expect(settledAskTitle(alarm)).toBe("휴대전화에 오후 7:30 알람을 맞출까요?");
    expect(settledAskTitle(alarm, "ko-KR-u-hc-h23")).toBe("휴대전화에 19:30 알람을 맞출까요?");
  });

  it("says when another bot works and what starts it, in the words of the routine screens", () => {
    vi.stubEnv("TZ", seoul);
    korean();
    expect(shown("scheduleFor", ["아침 요약", "비서"])).toBe(
      "\u200e“아침 요약” 자동 실행을 “비서” 봇에게 맡길까요?",
    );
    const from = (...parts: Parameters<typeof joinWords>[0]) => joinWords(parts, " · ");
    const [mail, git] = [say("emailTrigger"), say("gitEvent")];
    const { text, marks } = joinWords(
      [
        row(say("schedule"), say("cron", "Weekdays at 9:00 AM", "0 9 * * 1-5", newYork)),
        row(say("nextRun"), say("moment", "2026-10-19T09:00:00-04:00", newYork)),
        row(say("ends"), say("oneDay", "2026-10-24", newYork)),
        row(say("schedule"), joinWords([say("oneTime"), " (Asia/Seoul)"])),
        row(say("triggers"), joinWords([say("webhook"), git, say("chatMessage", "Slack")], ", ")),
        row(from(mail, say("whoStarts")), say("onlyMe")),
        row(from(mail, say("whoStarts")), say("anyoneAt", "example.test")),
        row(from(git, say("eventField", "user")), '"octocat"'),
        // What the bot wrote stays, even where it reads like a phrase.
        row(say("webhook"), 'Webhook: "Only me"'),
        row(say("instructions"), "One-time\nWebhook"),
      ],
      "\n",
    );
    const rows = askRows({ kind: "ask", text: "", detail: text, words: { detail: marks } });
    expect(rows.map(({ name, text }) => `${name}: ${text}`)).toEqual([
      "일정: 주중 오전 9:00에 (America/New_York)",
      "다음 실행: 2026년 10월 19일 월요일 오후 10:00 (America/New_York: 2026년 10월 19일 월요일 오전 9:00)",
      "종료일: 2026년 10월 24일 토요일 (America/New_York)",
      "일정: 한 번 (Asia/Seoul)",
      "실행 조건: 다른 프로그램 신호(웹훅), Git 이벤트, Slack 메시지",
      "이메일 · 시작할 수 있는 사람: 나만",
      "이메일 · 시작할 수 있는 사람: @example.test의 모든 사용자",
      'Git 이벤트 · 사용자: "octocat"',
      '다른 프로그램 신호(웹훅): Webhook: "Only me"',
      "지침: One-time\nWebhook",
    ]);
  });

  it.each<[Parameters<typeof shown>[0], string[], string, string?]>([
    // The clock of the zone it names, as the device writes times.
    [
      "cron",
      ["-", "30 18 * * 2,4", seoul],
      "매주 화요일 및 목요일 18:30에 (Asia/Seoul)",
      "ko-KR-u-hc-h23",
    ],
    ["cron", ["-", "0 9,17 * * *", seoul], "매일 09:00 및 17:00에 (Asia/Seoul)", "ko-KR-u-hc-h23"],
    ["cron", ["-", "0 */5 * * *", seoul], "매 5 시간 (Asia/Seoul)"],
    // No zone where it is the device's own.
    ["cron", ["-", "0 */5 * * *", "Pacific/Honolulu"], "매 5 시간"],
    ["cron", ["-", "5 8 31 * *", seoul], "매월 31일 08:05 (Asia/Seoul)", "ko-KR-u-hc-h23"],
    ["cron", ["-", "5 8 1 * *", seoul], "매월 1일 08:05 (Asia/Seoul)", "ko-KR-u-hc-h23"],
    // A schedule that this app has no words for stays as stored.
    ["cron", ["Yearly", "0 9 1 1 *", seoul], "Yearly (0 9 1 1 *, Asia/Seoul)"],
    ["eventField", ["pull_request"], "풀 리퀘스트"],
    ["eventField", ["sender"], "보낸 사람"],
    ["eventField", ["priority"], "priority"],
    ["oneDay", ["Mon 2026-12-28", seoul], "2026년 12월 28일 월요일 (Asia/Seoul)"],
    // Another name of the device's own zone.
    ["oneDay", ["Mon 2026-12-28", "US/Hawaii"], "2026년 12월 28일 월요일"],
    [
      "someDays",
      ["Mon 2026-12-28", "Sun 2027-01-03", newYork],
      "2026년 12월 28일 월요일 – 2027년 1월 3일 일요일 (America/New_York)",
    ],
    [
      "someDays",
      ["Mon 2026-12-28", "Sun 2027-01-03", "Pacific/Honolulu"],
      "2026년 12월 28일 월요일 – 2027년 1월 3일 일요일",
    ],
    ["weekHours", ["Tue, Thu, Fri", "00:00", "12:30"], "화, 목, 금 오전 12:00 – 오후 12:30"],
    ["weekHours", ["Sat, Sun", "18:00", "24:00"], "토, 일 오후 6:00 – 오전 12:00"],
    ["weekHours", ["Tue", "00:30", "24:00"], "화 오전 12:30 – 오전 12:00"],
    ["weekHours", ["Tue, Thu", "10:00", "18:30"], "Tue, Thu 10:00 – 18:30", "en-GB"],
    ["weekHours", ["Every day", "09:00", "24:00"], "매일 09:00 – 00:00", "ko-KR-u-hc-h23"],
    ["weekHours", ["Every day", "00:00", "24:00"], "매일 · 종일"],
    // What this app does not know stays as stored.
    ["oneDay", ["Mon 2026-13-40", seoul], "Mon 2026-13-40 (Asia/Seoul)"],
    ["weekHours", ["Mon, Noday", "09:00", "18:00"], "Mon, Noday 09:00–18:00"],
    ["weekHours", ["Mon", "9am", "18:00"], "Mon 9am–18:00"],
    // The macro's stand-in in tests counts in English alone.
    ["minutes", ["1"], "1 minute"],
    ["minutes", ["many"], "many minutes"],
    ["startTimer", ["1 hour 30 minutes"], "휴대전화에서 1 hour 30 minutes 타이머를 시작할까요?"],
    ["startTimer", ["1 hours 2 second"], "휴대전화에서 1 hour 2 seconds 타이머를 시작할까요?"],
    ["phoneDay", ["Fri 2026-13-40"], "Fri 2026-13-40"],
    ["weekdays", ["Every day"], "매일"],
    ["weekdays", ["Tue, Thu"], "Tue, Thu", "en-GB"],
    ["weekdays", ["Mon, Noday"], "Mon, Noday"],
    ["setAlarm", ["00:05"], "휴대전화에 오전 12:05 알람을 맞출까요?"],
    ["setAlarm", ["7am"], "Set an alarm for 7am on your phone?"],
  ])("writes %s %j wherever the device is", (phrase, values, text, dates) => {
    vi.stubEnv("TZ", "Pacific/Honolulu");
    korean();
    expect(shown(phrase, values, dates)).toBe(text);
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

describe("detailLayout", () => {
  const why = { text: "why", explains: true };
  const [url, command] = [{ text: "https://a.test/" }, { text: "rm -r /tmp/x" }];

  it("keeps why in the card and every other row behind the button when folded", () => {
    const layout = detailLayout([why, url, command], true);
    expect(layout).toMatchObject({ explains: [why], rows: [url, command], inCard: [] });
    expect(layout.hiddenAfter(2)).toEqual([url, command]);
  });

  it("shows the rows unfolded and hides only what does not fit", () => {
    const layout = detailLayout([why, url, command]);
    expect(layout).toMatchObject({ explains: [why], inCard: [url, command] });
    expect(layout.hiddenAfter(1)).toEqual([command]);
    expect(layout.hiddenAfter(2)).toEqual([]);
  });
});
