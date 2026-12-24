import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { addHealthRecords } from "./with-health-records.js";

const android = "modules/rakazo-phone-data/android/src/main";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const names = (entries = []) => entries.map((entry) => entry.$["android:name"]);

it("걸음과 수면을 읽는 권한만 더하고, 안드로이드만 열 수 있는 설명 화면을 한 번 적는다", () => {
  const start = { manifest: { application: [{ $: { "android:name": ".MainApplication" } }] } };
  const { manifest } = addHealthRecords(addHealthRecords(start));
  expect(names(manifest["uses-permission"])).toEqual([
    "android.permission.health.READ_STEPS",
    "android.permission.health.READ_SLEEP",
  ]);
  const [screen, ...others] = manifest.application[0].activity;
  expect(others).toEqual([]);
  expect(screen.$["android:permission"]).toBe("android.permission.START_VIEW_PERMISSION_USAGE");
  const [filter] = screen["intent-filter"];
  expect(names(filter.action)).toEqual(["android.intent.action.VIEW_PERMISSION_USAGE"]);
  expect(names(filter.category)).toEqual(["android.intent.category.HEALTH_PERMISSIONS"]);
  const [, kotlin] = screen.$["android:name"].match(/^com\.rakazo\.phonedata\.(\w+)$/);
  expect(read(`${android}/java/com/rakazo/phonedata/${kotlin}.kt`)).toContain(`class ${kotlin} `);
});

it("모든 빌드에 들어가는 모듈은 건강 권한을 적지 않고, 설명은 21개 언어로 있다", () => {
  expect(read(`${android}/AndroidManifest.xml`)).not.toContain("permission.health");
  const uses = readdirSync(new URL(`../${android}/res`, import.meta.url)).map(
    (folder) =>
      read(`${android}/res/${folder}/strings.xml`).match(/"phone_data_health_use">([^<]+)</)?.[1],
  );
  expect(uses).not.toContain(undefined);
  expect(new Set(uses).size).toBe(21);
});
