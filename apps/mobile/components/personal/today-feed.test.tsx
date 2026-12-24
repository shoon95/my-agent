// @vitest-environment jsdom

import { router } from "expo-router";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import TodayScreen from "../../app/today";

const { day } = vi.hoisted(() => ({
  day: {
    today: "2026-12-22",
    enabled: true,
    interests: "",
    nextCheck: 0,
    goals: [],
    tasks: [],
    meetings: [],
    holidays: [],
    followups: [],
    feed: [
      { id: "1", text: "메일을 확인하지 못해요.", at: 0, kind: "connection" },
      { id: "2", text: "발표를 연습해요.", at: 0, kind: "suggestion" },
      { id: "3", text: "오늘 일정\n- 종일 휴가", at: 0, kind: "morning" },
      { id: "4", text: "오전 10:00 치과 준비물", at: 0, kind: "meeting" },
    ],
  },
}));
const box = vi.hoisted(
  () =>
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement(tag, null, children),
);
vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: {},
  Pressable: box("div"),
  RefreshControl: () => null,
  ScrollView: box("div"),
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Switch: () => null,
  Text: box("span"),
  TextInput: () => null,
  View: box("div"),
}));
vi.mock("./PersonalTabs", () => ({ PersonalTabs: () => null }));
vi.mock("./MiniApps", () => ({ MiniApps: () => null }));
vi.mock("./DeviceSources", () => ({ DeviceSources: () => null }));
vi.mock("./GoogleConnections", () => ({ GoogleConnections: () => null }));
vi.mock("./ConnectionVault", () => ({ ConnectionVault: () => null }));
vi.mock("./PeopleConnections", () => ({ PeopleConnections: () => null, phone: () => null }));
vi.mock("./PersonMatches", () => ({ TodayMatches: () => null }));
vi.mock("./RecurringPayments", () => ({ RecurringPayments: () => null }));
vi.mock("./Workspace", () => ({ Workspace: box("section") }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label, onPress }: { label: string; onPress: () => void }) =>
    createElement("button", { type: "button", onClick: onPress }, label),
}));
vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../../lib/navigation/screen-header", () => ({ useScreenHeader: () => {} }));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/meetings/recording-device", () => ({ useRecordingAccount: () => "account" }));
vi.mock("../../lib/meetings/personal-api", () => ({ onPersonalChange: () => () => {} }));
vi.mock("../../lib/query/query", () => ({ accountQuery: () => ({}), queryClient: {} }));
vi.mock("../../lib/query/screen-query", () => ({ useScreenQuery: () => ({ data: day }) }));
vi.mock("../../lib/settings/personal-server", () => ({ personalServer: () => true }));
vi.mock("../../lib/platform/app-foreground", () => ({ useAppForeground: () => true }));

it("끊긴 연결 카드에서만 연결 화면을 열 수 있다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TodayScreen />));
    expect(host.textContent).toContain("연결 끊김 ·");
    expect(host.textContent).toContain("비서의 제안 ·");
    expect(host.textContent).toMatch(/아침 브리핑 · .*오늘 일정\n- 종일 휴가/);
    expect(host.textContent).toMatch(/회의 전 준비물 · .*오전 10:00 치과 준비물/);
    const reconnect = [...host.querySelectorAll("button")].filter(
      (button) => button.textContent === "다시 연결",
    );
    expect(reconnect).toHaveLength(1);
    act(() => reconnect[0]!.click());
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/today",
      params: { section: "connections" },
    });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
