import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { screenMakesKeyboardRoom } from "./screen-keyboard";

const mobile = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(resolve(mobile, path), "utf8");

/** 앱의 화면 이름. 설정은 안쪽 화면을 따로 띄우므로 밖에서는 하나로 센다. */
function routes(folder: string) {
  return readdirSync(resolve(mobile, folder), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !/(^|\/)[_+]/.test(file))
    .map((file) => file.slice(0, -".tsx".length));
}
const settings = routes("app/(settings)");
const screens = [
  "(settings)",
  ...routes("app").filter((route) => !route.startsWith("(settings)/")),
];

/** 비우지 않아도 되는 까닭이 코드에 그대로 있는지 본다. 없어지면 글 칸이 자판에 가린다. */
const raisesItself = (path: string) => () =>
  expect(read(path)).toMatch(/<(Window)?KeyboardAvoidingView\b|useThreadKeyboard\(/);
const isSheet = (route: string) => () =>
  expect(read("app/_layout.tsx")).toMatch(
    new RegExp(`name="${route}"\\s+options=\\{\\{[^}]*presentation: "formSheet",`),
  );
const hasNoField = (path: string) => () =>
  expect(read(path)).not.toMatch(/<(\w*Input|\w*InputRow|SettingsTextRow)\b/);
const leftAlone: Record<string, () => void> = {
  thread: raisesItself("components/thread/thread-screen.tsx"),
  "group-thread": () => expect(read("app/group-thread.tsx")).toContain('from "./thread"'),
  "new-group": raisesItself("app/new-group.tsx"),
  share: raisesItself("app/share.tsx"),
  "mail/index": raisesItself("app/mail/index.tsx"),
  computer: raisesItself("app/computer.tsx"),
  invite: isSheet("invite"),
  "new-organization": isSheet("new-organization"),
  "page-share": isSheet("page-share"),
  index: hasNoField("app/index.tsx"),
  "(settings)": () =>
    expect(settings.filter((route) => !screenMakesKeyboardRoom("android", route))).toEqual([]),
};

describe("안드로이드에서 자판만큼 아래를 비우는 화면", () => {
  it("따로 피하는 화면만 빼고 모두 비운다", () => {
    const skipped = screens.filter((route) => !screenMakesKeyboardRoom("android", route));

    expect(skipped.sort()).toEqual(Object.keys(leftAlone).sort());
  });

  it.each(Object.entries(leftAlone))("%s 화면은 비우지 않아도 되는 까닭이 남아 있다", (_, check) =>
    check(),
  );

  // 작은 폰에서는 자판 위에 남은 자리가 메모와 도구, 단추를 모두 담기에 모자란다.
  it("사진에 표시하는 화면은 자리가 모자라면 보내기 단추까지 스크롤된다", () => {
    expect(read("components/media/image-markup.tsx")).toMatch(
      /<ScrollView\s+style=\{\[styles\.panel,.*sending\.run\(.*<\/ScrollView>\s+<\/KeyboardAvoidingView>/s,
    );
  });

  it("아이폰은 화면마다 정한 대로 두고 비우지 않는다", () => {
    expect(screens.filter((route) => screenMakesKeyboardRoom("ios", route))).toEqual([]);
  });

  // 설정 안쪽 화면은 `settings-layout.test.tsx`가 실제로 그려서 본다.
  it("앱의 화면 틀이 이 화면들을 감싼다", () => {
    expect(read("app/_layout.tsx")).toMatch(
      /screenMakesKeyboardRoom\(Platform\.OS, route\.name\) \? \(\s*<ScreenKeyboardFrame>\{children\}<\/ScreenKeyboardFrame>/,
    );
  });
});
