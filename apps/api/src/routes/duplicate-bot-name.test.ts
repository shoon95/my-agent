import { expect, it } from "vitest";
import { duplicateBotName } from "./bots.js";

it("한글 이름을 복제하면 '사본'을 붙이고 나머지는 그대로 둔다", () => {
  expect(duplicateBotName("여행 준비")).toBe("여행 준비 사본");
  expect(duplicateBotName("Trip")).toBe("Trip copy");
  expect(duplicateBotName(" ")).toBe("");
});
