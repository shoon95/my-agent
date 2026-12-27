// @vitest-environment jsdom

import * as Clipboard from "expo-clipboard";
import { router, useLocalSearchParams, useRoute } from "expo-router";
import type { ReactNode } from "react";
import { act, Children, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import { expect, it, vi } from "vitest";
import TodayScreen from "../../app/today";
import { requestPersonal } from "../../lib/meetings/personal-api";
import { openLinkedScreen, registerLinkNavigation } from "../../lib/navigation/linked-screens";
import { refreshBirthdays } from "../../lib/phone-data/birthdays";
import { openMailDraft } from "../../lib/platform/open-url";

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
  disabled?: boolean;
  onPress?: () => void;
};
type Sheet = { subtitle: string; onClose: () => void; children: ReactNode };
type Group = { label?: string; footer?: string; children: ReactNode };
type Input = { value: string; accessibilityLabel: string; onChangeText: (text: string) => void };
const box = vi.hoisted(
  () =>
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement(tag, null, children),
);
vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: vi.fn() },
  Pressable: box("div"),
  RefreshControl: () => null,
  ScrollView: box("div"),
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Switch: () => null,
  Text: box("span"),
  // 누르면 "적던 글"을 쓴 것으로 친다.
  TextInput: ({ value, accessibilityLabel, onChangeText }: Input) =>
    createElement("input", {
      "aria-label": accessibilityLabel,
      readOnly: true,
      value,
      onClick: () => onChangeText("적던 글"),
    }),
  View: ({ onFocus, children }: { onFocus?: () => void; children?: ReactNode }) =>
    createElement("div", { onFocus }, children),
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
  NativeActionButton: ({ label, accessibilityLabel, disabled, onPress }: Button) =>
    createElement(
      "button",
      { type: "button", "aria-label": accessibilityLabel, disabled, onClick: onPress },
      label,
    ),
}));
vi.mock("../native/form-modal-sheet", () => ({
  FormModalSheet: ({ subtitle, onClose, children }: Sheet) =>
    createElement(
      "dialog",
      {},
      subtitle,
      children,
      createElement("button", { type: "button", "aria-label": "닫기", onClick: onClose }),
    ),
}));
vi.mock("../settings/settings-group", () => ({
  SettingsGroup: ({ label, footer, children }: Group) =>
    Children.toArray(children).length
      ? createElement("section", {}, label, children, createElement("footer", {}, footer))
      : null,
  SettingsFooter: () => null,
  useStackedSettings: () => false,
  // 누르면 "고친 글"로 바꾼 것으로 친다.
  SettingsInputRow: ({ value, accessibilityLabel, onChangeText }: Input) =>
    createElement("textarea", {
      "aria-label": accessibilityLabel,
      readOnly: true,
      value,
      onClick: () => onChangeText("고친 글"),
    }),
  SettingsRow: ({ title, detail, trailing, onPress }: Button) =>
    createElement(
      "div",
      {},
      createElement("button", { type: "button", "aria-label": title, onClick: onPress }, title),
      detail,
      trailing,
    ),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("../../lib/platform/open-url", () => ({ openMailDraft: vi.fn(async () => true) }));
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

it("참가할지 묻는 카드에서 참가하고, 시작 전에는 그만둘 수 있다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(requestPersonal).mockClear();
  const host = document.createElement("div");
  const root = createRoot(host);
  const { feed } = day;
  const show = async (ask: string | null) => {
    const note = {
      id: "m",
      text: "오전 10:00 주간 회의에 들어갈까요?",
      at: 0,
      kind: "attend",
      link: "https://meet.google.com/abc-defg-hij",
      ask,
    };
    Object.assign(day, { feed: [note] });
    await act(async () => root.render(<TodayScreen />));
  };
  const labels = () => [...host.querySelectorAll("button")].map((button) => button.textContent);
  const press = (label: string) =>
    act(async () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click(),
    );
  try {
    await show("asked");
    expect(host.textContent).toMatch(/회의 참가 · .*참가자 동의.*답이 없으면 들어가지 않아요/);
    expect(host.textContent).toContain("들어갈까요?meet.google.com/abc-defg-hij");
    expect(labels()).not.toContain("숨기기");
    await press("참가");
    await press("건너뛰기");
    await show("approved");
    expect(labels()).not.toContain("참가");
    await press("참가 취소");
    expect(vi.mocked(requestPersonal).mock.calls.map(([, , action]) => action)).toEqual([
      { action: "attend", id: "m", to: "join" },
      { action: "attend", id: "m", to: "skip" },
      { action: "attend", id: "m", to: "skip" },
    ]);
    for (const ask of ["done", "failed", null]) {
      await show(ask);
      expect(labels()).toContain("숨기기");
      expect(labels()).not.toContain("참가");
    }
  } finally {
    Object.assign(day, { feed });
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

it("답장 초안은 눌러야 쓰고, 고친 글을 메일 앱으로 가져간다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(requestPersonal).mockClear();
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = async (state?: string, text = "", at = 1) => {
    const to = "kim@example.com";
    const reply = state && { state, to, subject: "Re: 견적", text, at };
    const left = [
      { id: "a", text: "견적서", detail: "기한 오늘", reply },
      { id: "b", text: "회식", detail: "주간 회의" },
    ];
    Object.assign(day, { promises: { summary: "2개", left, removed: [] } });
    await act(async () => root.render(<TodayScreen />));
  };
  const find = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
  const press = (name: string) => act(async () => find(name)!.click());
  const written = () => host.querySelector("textarea")?.value;
  const asked = () => vi.mocked(requestPersonal).mock.calls.map(([, , action]) => action);
  const ask = { action: "promise", id: "a", to: "reply" };
  try {
    // 옛 서버에는 답장 초안이 없다.
    await show();
    await press("하겠다고 한 일");
    expect(host.textContent).not.toMatch(/답장 초안|그 문장과 메일 제목/);
    await show("none");
    expect(host.textContent).toMatch(/그 문장과 메일 제목.*AI 모델 회사로 가요/);
    expect(find("회식 답장 초안")).toBeNull();
    await press("견적서 답장 초안");
    expect(asked()).toEqual([ask]);
    await show("writing");
    expect(find("견적서 쓰는 중")?.disabled).toBe(true);
    expect(find("견적서 답장 초안")).toBeNull();
    await show("failed");
    expect(host.textContent).toContain("답장 초안을 쓰지 못했어요");
    expect(find("견적서 답장 초안")?.disabled).toBe(false);

    await show("ready", "처음 글");
    expect(host.textContent).not.toMatch(/쓰지 못했어요|쓰는 중/);
    expect(written()).toBe("처음 글");
    await press("견적서 복사");
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("처음 글");
    expect(find("견적서 복사했어요")).not.toBeNull();
    await press("견적서 답장 초안 고치기");
    expect(find("견적서 복사했어요")).toBeNull();
    // 창을 닫았다 열어도 고친 글은 남는다.
    await press("닫기");
    await press("하겠다고 한 일");
    expect(written()).toBe("고친 글");
    await press("견적서 메일 앱에서 열기");
    expect(openMailDraft).toHaveBeenCalledWith({
      to: "kim@example.com",
      subject: "Re: 견적",
      body: "고친 글",
    });
    expect(Alert.alert).not.toHaveBeenCalled();
    vi.mocked(openMailDraft).mockResolvedValueOnce(false);
    await press("견적서 메일 앱에서 열기");
    expect(vi.mocked(Alert.alert).mock.lastCall?.[1]).toMatch(/복사/);

    await press("견적서 다시 쓰기");
    expect(asked()).toHaveLength(1);
    const [, warning, choices] = vi.mocked(Alert.alert).mock.lastCall!;
    expect(warning).toMatch(/고친 글은 사라져요/);
    await act(async () => choices!.find(({ style }) => style !== "cancel")!.onPress!());
    expect(asked()).toEqual([ask, ask]);
    await show("ready", "새 글", 2);
    expect(written()).toBe("새 글");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("답을 기다리는 메일도 같은 목록에서 다시 묻는 글을 쓰고, 할 일로는 옮기지 않는다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(requestPersonal).mockClear();
  vi.mocked(openMailDraft).mockClear();
  const host = document.createElement("div");
  const root = createRoot(host);
  const row = (id: string, text: string, state = "none") => {
    const reply = { state, to: "kim@example.com", subject: "Re: 견적", text: "처음 글", at: 1 };
    return { id, text, detail: "12월 18일에 보냄", reply };
  };
  const show = async (nudges?: object) => {
    const left = [row("p", "견적서 보낼게요")];
    Object.assign(day, { promises: { summary: "1개", left, removed: [] }, nudges });
    await act(async () => root.render(<TodayScreen />));
  };
  const find = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
  const press = (name: string) => act(async () => find(name)!.click());
  const sheet = () => host.querySelector("dialog")!.textContent;
  const removed = [row("c", "일정 조율")];
  try {
    // 옛 서버는 nudges를 주지 않는다.
    for (const nudges of [undefined, { summary: "없음", left: [], removed }]) {
      await show(nudges);
      expect(host.textContent).not.toContain("답을 기다리는 메일");
      expect(host.textContent).toContain("하겠다고 한 일");
    }
    const failed = row("b", "시안 문의", "failed");
    await show({ summary: "2개", left: [row("a", "견적 문의"), failed], removed });
    await press("답을 기다리는 메일");
    expect(host.querySelectorAll("dialog")).toHaveLength(1);
    expect(sheet()).not.toMatch(/할 일에 넣기|답장 초안|회의록|견적서/);
    expect(sheet()).toContain("다시 묻는 글을 쓰지 못했어요");
    expect(sheet()).toMatch(/알린 지 14일.*메일 제목과 보낸 날이 AI 모델 회사로 가요/);
    expect(sheet()).toContain("목록에서 뺀 메일일정 조율");
    await press("견적 문의 다시 묻는 글");
    await press("시안 문의 끝냈어요");
    await press("일정 조율 되살리기");

    await show({ summary: "1개", left: [row("a", "견적 문의", "ready")], removed });
    await press("견적 문의 다시 묻는 글 고치기");
    await press("견적 문의 메일 앱에서 열기");
    expect(openMailDraft).toHaveBeenCalledWith({
      to: "kim@example.com",
      subject: "Re: 견적",
      body: "고친 글",
    });
    await press("견적 문의 다시 쓰기");
    const [title, , choices] = vi.mocked(Alert.alert).mock.lastCall!;
    expect(title).toContain("다시 묻는 글을 다시 쓸까요?");
    await act(async () => choices!.find(({ style }) => style !== "cancel")!.onPress!());
    expect(vi.mocked(requestPersonal).mock.calls.map(([, , action]) => action)).toEqual([
      { action: "nudge", id: "a", to: "reply" },
      { action: "nudge", id: "b", to: "remove" },
      { action: "nudge", id: "c", to: "restore" },
      { action: "nudge", id: "a", to: "reply" },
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

it("적던 목표는 화면이 '오늘'로 바뀌었다가 돌아와도 남는다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = async (section?: string) => {
    vi.mocked(useLocalSearchParams).mockReturnValue(section ? { section } : {});
    await act(async () => root.render(<TodayScreen />));
  };
  const goal = () => host.querySelector<HTMLInputElement>('[aria-label="새 목표"]');
  try {
    await show("goals");
    act(() => goal()!.click());
    await show();
    expect(goal()).toBeNull();
    await show("goals");
    expect(goal()?.value).toBe("적던 글");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("글 칸을 누른 뒤에 연결 끊김 알림이 오면 '오늘'을 바꾸지 않고 위에 새로 연다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(useLocalSearchParams).mockReturnValue({ section: "goals" });
  const host = document.createElement("div");
  const root = createRoot(host);
  const dispatch = vi.fn();
  const unregister = registerLinkNavigation({
    dispatch,
    getRootState: () => ({
      stale: false,
      type: "stack",
      key: "app-stack",
      index: 1,
      routeKeySeq: 2,
      routeNames: ["index", "thread", "today"],
      routes: [
        { name: "index", key: "index" },
        { name: "today", key: useRoute().key, params: { section: "goals" } },
      ],
    }),
  });
  const opened = () => {
    openLinkedScreen("shoonagent://today?section=connections");
    return dispatch.mock.lastCall?.[0].payload.routes.length;
  };
  try {
    await act(async () => root.render(<TodayScreen />));
    expect(opened()).toBe(2);
    const goal = host.querySelector('[aria-label="새 목표"]');
    act(() => void goal?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
    expect(opened()).toBe(3);
    // 닫힌 화면의 표시는 남기지 않는다.
    act(() => root.unmount());
    expect(opened()).toBe(2);
  } finally {
    unregister();
    vi.unstubAllGlobals();
  }
});
