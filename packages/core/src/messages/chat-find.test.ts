import { expect, it } from "vitest";
import { chatFindMatcher } from "./chat-find.js";

const finds = (query: string, text: string) => chatFindMatcher(query)?.(text);

it.each([
  ["part of a compound", "회의", "주간회의에서 정했어요"],
  ["a word with a particle", "회의", "회의는 미뤘어요"],
  ["one syllable", "의", "주간회의"],
  ["a missing space", "할일", "오늘 할 일이에요"],
  ["an extra space", "할 일", "할일 목록"],
  ["a missing space late in a compound", "회의시간", "주간회의 시간은 3시"],
  ["a line break for a space", "내일 회의", "내일\n회의"],
  ["a missing space after Latin", "PDF파일", "사내PDF 파일을 보냈어요"],
  ["an extra space after Latin", "PDF 파일", "PDF파일을 보냈어요"],
  ["a missing space before a number", "10월5일", "10월 5일에 만나요"],
  ["an extra space before a number", "10월 5일", "10월5일에 만나요"],
  ["a missing space in a short time", "3시", "오후 3 시"],
  ["an extra space in a short time", "3 시", "오후3시"],
  ["Markdown marks inside a word", "회의는", "**회의**는 미뤘어요"],
  ["a decomposed file name", "계약서", "계약서.pdf".normalize("NFD")],
  ["another letter case", "invoice", "Your INVOICE is ready"],
  ["characters a pattern would read", "50% (a+b)?", "off 50% (a+b)?"],
])("finds %s", (_case, query, text) => {
  expect(finds(query, text)).toBe(true);
});

it.each([
  ["a short word across two others", "가방", "내가 방에 두고 왔어요"],
  ["a short word after a Latin name's particle", "가방", "AI가 방금 답했어요"],
  ["a time inside a longer number", "3시", "오후 13 시"],
  ["a spaced time inside a longer number", "3 시", "13시"],
  ["a date inside another date", "1월15일", "11월 15일"],
  ["a short amount inside another word", "약5분", "예약 5분 전"],
  ["Latin inside another name", "AI비서", "OPENAI 비서"],
  ["Latin words run together", "a b", "ab"],
  ["one Latin word split in two", "another", "an other"],
  ["digits run together", "1 0", "10"],
  ["one number split in two", "10", "1 0"],
  ["any character for a dot", "3.5", "3a5"],
])("does not find %s", (_case, query, text) => {
  expect(finds(query, text)).toBe(false);
});

it("has nothing to look for in a blank query", () => {
  expect(chatFindMatcher(" \n")).toBeNull();
});
