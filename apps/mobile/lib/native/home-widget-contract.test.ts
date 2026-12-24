import { readdirSync, readFileSync } from "node:fs";
import { darkTokens, lightTokens } from "@rakazo/ui-tokens";
import { expect, it } from "vitest";
import { UI_LOCALES } from "../i18n/ui-locale";

const file = (path: string) => new URL(`../../${path}`, import.meta.url);
const read = (path: string) => readFileSync(file(path), "utf8");
const main = "modules/rakazo-home-widget/android/src/main";
const values = (xml: string) =>
  Object.fromEntries(
    [...xml.matchAll(/<(?:string|color) name="home_widget_(\w+)">([^<]*)</g)].map((match) => [
      match[1],
      match[2],
    ]),
  );
const kotlin = (name: string) => read(`${main}/java/com/rakazo/homewidget/${name}.kt`);

it("앱이 부르는 이름이 네이티브에 있다", () => {
  const bridge = read("lib/native/home-widget.ts");
  const names = [...bridge.matchAll(/^ {2}(\w+)\(/gm)].map((match) => match[1]);
  expect(names).toEqual(["placed", "show", "setWork", "clear"]);
  for (const name of names) {
    expect(kotlin("RakazoHomeWidgetModule")).toContain(`AsyncFunction("${name}")`);
  }
});

it("위젯 파일은 백업에 들어가지 않는 자리에 둔다", () => {
  expect(kotlin("HomeWidget")).toContain('File(context.noBackupFilesDir, "home-widget.json")');
});

it("제목을 가릴 때는 달력에 제목을 묻지도 않고, 어디에도 로그를 남기지 않는다", () => {
  expect(kotlin("PhoneCalendar")).toContain("Instances.TITLE.takeIf { titles }");
  for (const name of readdirSync(file(`${main}/java/com/rakazo/homewidget`))) {
    expect(kotlin(name.replace(".kt", "")), name).not.toMatch(/\bLog\b|println/);
  }
});

it("알림 통로는 알림 설정과 상관없이 기다리는 작업을 더하고, 로그인이 끊기면 지운다", () => {
  const service = read(
    "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/RakazoNotificationService.kt",
  );
  expect(service).toMatch(
    /addWaiting\(this, storage\.spaceId, waiting\.associate \{ it\.runId to if \(it\.groupId == null\) listOfNotNull\("bot", it\.botId, it\.sideThreadId\)\.joinToString\(":"\) else "group:\$\{it\.groupId\}" \}\)\s+questions\.fresh\(waiting, settings\)/,
  );
  expect(service).toContain("getOrElse { if (it is ApiException && it.status == 401) throw it");
  expect(service).toMatch(
    /status == 401\) \{\s+runIfCurrent\(generation\) \{ HomeWidget\.clear\(this\); stop\(\) \}/,
  );
});

it("앱을 열면 바뀐 것이 없어도 다시 그려, 폰 설정에서 바꾼 달력 허락을 반영한다", () => {
  expect(kotlin("RakazoHomeWidgetModule")).toMatch(
    /AsyncFunction\("show"\) \{[^}]*show\(it, titles\) \}[^}]*HomeWidget\.redraw\(context\)/,
  );
});

it("서버에 묻는 사이 위젯을 뗐는지는 파일을 고치는 잠금 안에서 본다", () => {
  expect(kotlin("RakazoHomeWidgetModule")).toContain(
    "HomeWidget.update(context) { setWork(it, next, HomeWidget.placed(context)) }",
  );
});

it("달력을 읽지 못해도 나머지를 그리고, 그리다 실패해도 맡은 일이 끝났다고 폰에 알린다", () => {
  expect(kotlin("PhoneCalendar")).toMatch(/catch \(_: RuntimeException\) \{\s+null\s/);
  expect(kotlin("HomeWidgetView")).toMatch(/finally \{\s+done\(\)/);
});

it("위젯의 글을 앱이 쓰는 모든 언어로 넣는다", () => {
  const english = values(read(`${main}/res/values/strings.xml`));
  const languages = readdirSync(file("modules/rakazo-notifications/android/src/main/res")).filter(
    (name) => /^values-(?!v\d)/.test(name),
  );
  expect(languages).toHaveLength(UI_LOCALES.length - 1);
  for (const language of languages) {
    const copy = values(read(`${main}/res/${language}/strings.xml`));
    expect(Object.keys(copy), language).toEqual(Object.keys(english));
    expect(copy.as_of, language).toContain("%1$s");
  }
});

it.each([
  ["values", lightTokens],
  ["values-night", darkTokens],
])("%s의 색이 앱과 같다", (folder, tokens) => {
  // 안드로이드는 투명도를 앞에 적는다.
  const android = (hex: string) => `#${hex.slice(7) || "FF"}${hex.slice(1, 7)}`;
  expect(values(read(`${main}/res/${folder}/colors.xml`))).toEqual({
    surface: android(tokens.popover),
    text: android(tokens.popoverForeground),
    text_muted: android(tokens.mutedForeground),
    action: android(tokens.primary),
    action_text: android(tokens.primaryForeground),
  });
});

it("다른 앱이 위젯의 화면과 수신기를 부르지 못하고, 폰 잠금 화면에는 놓을 수 없다", () => {
  const manifest = read(`${main}/AndroidManifest.xml`);
  expect(manifest).not.toContain('exported="true"');
  expect(manifest.match(/exported="false"/g)).toHaveLength(3);
  expect(read(`${main}/res/xml/home_widget.xml`)).toContain('"home_screen|not_keyguard"');
});

it("허락 창은 허락이 없을 때만, 전에 연 폰 설정이 도로 나오지 않게 비우고 연다", () => {
  const view = kotlin("HomeWidgetView");
  expect(view).toMatch(
    /Schedule\.AskAccess -> Intent\(context, CalendarAccessActivity::class\.java\)\s+\.addFlags\(Intent\.FLAG_ACTIVITY_CLEAR_TASK\)/,
  );
  expect(view.match(/CalendarAccessActivity/g)).toHaveLength(1);
  expect(view).toMatch(/Schedule\.Unread -> .*home_widget_calendar_unread/);
});
