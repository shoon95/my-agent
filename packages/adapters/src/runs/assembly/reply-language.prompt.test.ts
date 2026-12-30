import { expect, it } from "vitest";
import { replyLanguageInstruction } from "./reply-language.prompt.js";

const own = {
  readsKorean: true,
  nonOwnerChatRun: false,
  conversationThread: { externalConversationId: null },
};

it("앱을 한국어로 쓰는 사람에게는 늘 한국어로 쓰게 하고 예외를 남긴다", () => {
  const instruction = replyLanguageInstruction(own)!;
  expect(instruction).toContain("Always write what they read in Korean");
  expect(instruction).toContain("including routines, check-ins, background work");
  expect(instruction).toContain("only when the user asks for it, for a translation");
  // 조용히 있으라는 답을 번역하면 그 글자가 대화에 그대로 나온다.
  expect(instruction).toContain("NO_RESPONSE, exactly as written");
});

it("다른 말을 쓰는 사람, 손님의 대화, 여럿이 읽는 채널에는 붙이지 않는다", () => {
  expect(replyLanguageInstruction({ ...own, readsKorean: false })).toBeUndefined();
  expect(replyLanguageInstruction({ ...own, nonOwnerChatRun: true })).toBeUndefined();
  const channel = { externalConversationId: "channel" };
  expect(replyLanguageInstruction({ ...own, conversationThread: channel })).toBeUndefined();
});
