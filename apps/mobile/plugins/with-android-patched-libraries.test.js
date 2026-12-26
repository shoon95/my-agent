import { existsSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { watchPatches } from "./with-android-patched-libraries.js";

const settings = `extensions.configure(com.facebook.react.ReactSettingsExtension) { ex ->
  if (System.getenv('EXPO_USE_COMMUNITY_AUTOLINKING') == '1') {
    ex.autolinkLibrariesFromCommand()
  } else {
    ex.autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)
  }
}
`;
const result = watchPatches(settings);

it("패치가 바뀌어도 라이브러리의 자리를 다시 찾는다", () => {
  const files = result
    .match(/\.files\((.*?)\)/)?.[1]
    .split(", ")
    .map((file) => JSON.parse(file));
  expect(files).toContain("package.json");
  // 없는 파일은 말없이 건너뛰므로, 앱 폴더에서 본 자리에 정말 있는지까지 본다.
  const lock = files.find((file) => file.endsWith("pnpm-lock.yaml"));
  expect(existsSync(path.join(import.meta.dirname, "..", lock))).toBe(true);
});

it("이미 만들어 둔 안드로이드 폴더에서 다시 돌려도 한 번만 바꾼다", () => {
  expect(watchPatches(result)).toBe(result);
});

it("고칠 줄이 없으면 멈춘다", () => {
  expect(() => watchPatches("include ':app'")).toThrow(/no autolinking call/);
});
