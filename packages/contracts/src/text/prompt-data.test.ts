import { describe, expect, it } from "vitest";
import { escapePromptData, promptName } from "./prompt-data.js";

describe("promptName", () => {
  it("이름의 줄바꿈만 한 칸으로 바꾼다", () => {
    expect(promptName("주간\r\n장보기\u2028목록")).toBe("주간 장보기 목록");
    expect(promptName(" 장  보기\t")).toBe(" 장  보기\t");
  });
});

describe("escapePromptData", () => {
  it("escapes delimiters and existing entities without changing quotes", () => {
    expect(escapePromptData("&<tag>\"quoted\" 'single' &lt;")).toBe(
      "&amp;&lt;tag&gt;\"quoted\" 'single' &amp;lt;",
    );
    expect(escapePromptData("")).toBe("");
    expect(escapePromptData("plain text")).toBe("plain text");
  });
});
