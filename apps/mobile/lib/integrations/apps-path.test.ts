import { expect, it, vi } from "vitest";
import { appsPath, isAppsPath } from "./apps-path";

const personal = vi.hoisted(() => ({ on: false }));
vi.mock("../settings/personal-server", () => ({ personalServer: () => personal.on }));

it("모아에서는 연결 탭을, 다른 서버에서는 앱 목록을 연다", () => {
  personal.on = false;
  expect([appsPath(), isAppsPath("/integrations"), isAppsPath("/today")]).toEqual([
    "/integrations",
    true,
    false,
  ]);
  personal.on = true;
  expect([appsPath(), isAppsPath("/integrations"), isAppsPath("/today")]).toEqual([
    "/today?section=connections",
    true,
    true,
  ]);
});
