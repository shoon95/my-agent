import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BUILTIN_AGENT_SKILLS } from "./builtin-skills.prompt.js";

// 이 패키지는 i18n에 기대지 않아 파일을 글로 읽는다.
const catalog = readFileSync(
  new URL("../../../i18n/src/korean-catalog.ts", import.meta.url),
  "utf8",
);

it("모든 기본 스킬에 한국어 설명이 있다 (빠졌으면 korean-catalog.ts의 KOREAN_SKILLS에 넣는다)", () => {
  expect(
    BUILTIN_AGENT_SKILLS.map(({ description }) => description).filter(
      (description) => !catalog.includes(JSON.stringify(description)),
    ),
  ).toEqual([]);
});
