import { afterEach, expect, it, vi } from "vitest";
import { rpc } from "../api/api";
import { resetI18nForTests } from "../i18n/i18n";
import { fetchSpaceActivity, formatActivityRelativeTime } from "./activity";

vi.mock("../api/api", () => ({ rpc: vi.fn() }));
afterEach(() => resetI18nForTests());

it("asks for the runs of side chats, which this app can open", async () => {
  vi.mocked(rpc).mockResolvedValue({ runs: [] });
  await fetchSpaceActivity();
  expect(vi.mocked(rpc).mock.calls).toEqual([
    ["runs/list", { filter: "active", sideChats: true }],
    ["runs/list", { filter: "recent", sideChats: true }],
  ]);
});

it("formats older dates in the active language", () => {
  resetI18nForTests("de");
  const now = new Date(2026, 5, 15, 12);
  const previous = new Date(2025, 0, 15, 12);
  expect(formatActivityRelativeTime(previous.toISOString(), now)).toBe(
    previous.toLocaleDateString("de", { day: "numeric", month: "short", year: "numeric" }),
  );
});
