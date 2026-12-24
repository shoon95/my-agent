// @vitest-environment jsdom

import { router, useLocalSearchParams } from "expo-router";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import TodayScreen from "../../app/today";
import { requestPersonal } from "../../lib/meetings/personal-api";
import { refreshBirthdays } from "../../lib/phone-data/birthdays";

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
type Button = {
  label?: string;
  title?: string;
  accessibilityLabel?: string;
  detail?: string;
  trailing?: ReactNode;
  onPress?: () => void;
};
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
vi.mock("./Birthdays", () => ({ Birthdays: () => null }));
vi.mock("./DeviceSources", () => ({ DeviceSources: () => null }));
vi.mock("./GoogleConnections", () => ({ GoogleConnections: () => null }));
vi.mock("./ConnectionVault", () => ({ ConnectionVault: () => null }));
vi.mock("./PeopleConnections", () => ({ PeopleConnections: () => null, phone: () => null }));
vi.mock("./PersonMatches", () => ({ TodayMatches: () => null }));
vi.mock("./RecurringPayments", () => ({ RecurringPayments: () => null }));
vi.mock("./Workspace", () => ({ Workspace: box("section") }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({ label, accessibilityLabel, onPress }: Button) =>
    createElement(
      "button",
      { type: "button", "aria-label": accessibilityLabel, onClick: onPress },
      label,
    ),
}));
vi.mock("../native/form-modal-sheet", () => ({
  FormModalSheet: ({ subtitle, children }: { subtitle: string; children: ReactNode }) =>
    createElement("dialog", {}, subtitle, children),
}));
vi.mock("../settings/settings-group", () => ({
  SettingsGroup: ({ label, children }: { label?: string; children: ReactNode }) =>
    createElement("section", {}, label, children),
  SettingsRow: ({ title, detail, trailing, onPress }: Button) =>
    createElement(
      "div",
      {},
      createElement("button", { type: "button", "aria-label": title, onClick: onPress }, title),
      detail,
      trailing,
    ),
}));
vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../../lib/navigation/screen-header", () => ({ useScreenHeader: () => {} }));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/meetings/recording-device", () => ({ useRecordingAccount: () => "account" }));
vi.mock("../../lib/meetings/personal-api", () => ({
  onPersonalChange: () => () => {},
  requestPersonal: vi.fn(async () => ({})),
}));
vi.mock("../../lib/query/query", () => ({
  accountQuery: () => ({}),
  queryClient: { cancelQueries: async () => {}, setQueryData: () => {} },
}));
vi.mock("../../lib/query/screen-query", () => ({ useScreenQuery: () => ({ data: day }) }));
vi.mock("../../lib/phone-data/birthdays", () => ({ refreshBirthdays: vi.fn(async () => {}) }));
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

it("하겠다고 한 일은 남았을 때만 한 줄을 보이고, 마지막 것을 끝낸 뒤에도 목록에서 되살린다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = async (promises?: object) => {
    Object.assign(day, { promises });
    await act(async () => root.render(<TodayScreen />));
  };
  const press = (name: string) =>
    act(async () => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.click());
  const row = (id: string, text: string) => ({ id, text, detail: "기한 오늘" });
  const removed = [row("c", "일정 보낼게요")];
  const none = { summary: "남은 일이 없어요", left: [], removed };
  try {
    // 옛 서버는 promises를 주지 않는다.
    for (const promises of [undefined, none]) {
      await show(promises);
      expect(host.textContent).not.toContain("하겠다고 한 일");
    }
    const left = [row("a", "견적서 보낼게요"), row("b", "시안 보낼게요")];
    await show({ summary: "2개, 오늘까지 2개", left, removed });
    expect(host.textContent).toContain("하겠다고 한 일2개, 오늘까지 2개");
    expect(host.textContent).not.toContain("견적서");
    await press("하겠다고 한 일");
    await show({ summary: "2개, 오늘까지 2개", left, removed: [] });
    expect(host.textContent).not.toContain("목록에서 뺀 일");
    await press("견적서 보낼게요 끝냈어요");
    await press("시안 보낼게요 할 일에 넣기");
    await show(none);
    expect(host.querySelector("dialog")?.textContent).toMatch(
      /^남은 일이 없어요목록에서 뺀 일일정 보낼게요기한 오늘/,
    );
    await press("일정 보낼게요 되살리기");
    expect(vi.mocked(requestPersonal).mock.calls.map(([, , action]) => action)).toEqual([
      { action: "promise", id: "a", to: "remove" },
      { action: "promise", id: "b", to: "task" },
      { action: "promise", id: "c", to: "restore" },
    ]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("생일을 켜 두었으면 오늘 화면을 열 때만 연락처를 다시 볼지 정한다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  try {
    for (const birthdays of [undefined, null, { id: "a", count: 1 }]) {
      Object.assign(day, { birthdays });
      await act(async () => root.render(<TodayScreen />));
    }
    const ask = [1, "a", day.today];
    expect(vi.mocked(refreshBirthdays).mock.calls).toEqual([ask]);
    // 목표 탭도 같은 자료를 읽지만 연락처는 보지 않는다.
    vi.mocked(useLocalSearchParams).mockReturnValue({ section: "goals" });
    await act(async () => root.render(<TodayScreen key="goals" />));
    expect(refreshBirthdays).toHaveBeenCalledTimes(1);
    vi.mocked(useLocalSearchParams).mockReturnValue({});
    await act(async () => root.render(<TodayScreen key="goals" />));
    expect(vi.mocked(refreshBirthdays).mock.calls).toEqual([ask, ask]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
