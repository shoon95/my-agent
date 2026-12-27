import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { i18n } from "@lingui/core";
import { afterEach, expect, it } from "vitest";
import { KOREAN_SERVER_MESSAGES } from "./korean-server-messages.js";
import { errorText } from "./user-error.js";

afterEach(() => i18n.activate("en"));

it("한국어 화면에서만 서버 오류를 한국어로 바꾸고, 모르는 오류는 그대로 둔다", () => {
  const error = new Error("This transcript couldn’t be read.");
  expect(errorText(error)).toBe("This transcript couldn’t be read.");
  i18n.loadAndActivate({ locale: "ko", messages: {} });
  expect(errorText(error)).toBe("대화 기록을 읽지 못했어요.");
  expect(errorText(new Error("Some new failure."))).toBe("Some new failure.");
});

it("왼쪽 글은 서버가 실제로 보내는 글과 똑같다", () => {
  const root = join(import.meta.dirname, "../../..");
  const source = ["apps/api/src", "packages/adapters/src", "packages/core/src", "packages/db/src"]
    .flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
        .map((file) => readFileSync(join(root, dir, file), "utf8")),
    )
    .join("\n");
  expect(Object.keys(KOREAN_SERVER_MESSAGES).filter((said) => !source.includes(said))).toEqual([]);
});
