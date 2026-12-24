import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const kotlin = (file: string) =>
  read(`modules/rakazo-home-widget/android/src/main/java/com/rakazo/homewidget/${file}.kt`);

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
  for (const file of ["PhoneCalendar", "Agenda", "HomeWidget", "WidgetState"]) {
    expect(kotlin(file)).not.toMatch(/\bLog\b|println/);
  }
});

it("알림 통로는 알림 설정과 상관없이 기다리는 작업을 더하고, 로그인이 끊기면 지운다", () => {
  const service = read(
    "modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/RakazoNotificationService.kt",
  );
  expect(service).toMatch(
    /addWaiting\(this, storage\.spaceId, waiting\.associate \{ it\.runId to if \(it\.groupId == null && it\.sideThreadId == null\) it\.botId else null \}\)\s+if \(settings\.needsAttention\)/,
  );
  expect(service).toContain("getOrElse { if (it is ApiException && it.status == 401) throw it");
  expect(service).toMatch(
    /status == 401\) \{\s+runIfCurrent\(generation\) \{ HomeWidget\.clear\(this\); stop\(\) \}/,
  );
});
