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

const { day, home, writeComposerDraft } = vi.hoisted(() => ({
  home: { id: "home", shared: false },
  writeComposerDraft: vi.fn(),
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
  value?: string;
  trailing?: ReactNode;
  disabled?: boolean;
  onPress?: () => void;
};
type Toggle = { label: string; value: boolean; onChange: (value: boolean) => void };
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
  Pressable: ({ onPress, children }: { onPress: () => void; children?: ReactNode }) =>
    createElement("button", { type: "button", onClick: onPress }, children),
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
vi.mock("./Connections", () => ({ Connections: () => null, connectionTitle: () => "연결" }));
vi.mock("./PeopleConnections", () => ({ phone: () => null }));
vi.mock("./PersonMatches", () => ({ TodayMatches: () => null }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../ui/row-accessories", () => ({ Chevron: () => null }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/bots/main-bot", () => {
  const main = { id: "mine", name: "비서", spaceId: "home", threadId: "talk" };
  return {
    useMainBot: () => ({ me: { userId: "me" }, spaces: { data: { spaces: [home] } }, main }),
  };
});
vi.mock("../../lib/composer/composer-draft", () => ({
  composerDraftScope: (...ids: unknown[]) => ids.join("/"),
  readComposerDraft: () => undefined,
  writeComposerDraft,
}));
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
  SettingsSwitch: ({ label, value, onChange }: Toggle) =>
    createElement("button", { type: "button", onClick: () => onChange(!value) }, label),
  SettingsRow: ({ title, detail, value, trailing, onPress }: Button) =>
    createElement(
      "div",
      {},
      createElement("button", { type: "button", "aria-label": title, onClick: onPress }, title),
      detail,
      value,
      trailing,
    ),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("../../lib/platform/open-url", () => ({ openMailDraft: vi.fn(async () => true) }));
vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/native/native", () => ({ native: {}, useMobileTokens: () => ({}) }));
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

type Screen = { host: HTMLElement; press: (name: string) => Promise<void> };
/** 화면을 열고 글이나 이름으로 누른다. 끝나면 닫는다. */
async function visit(section: string | undefined, work: (screen: Screen) => Promise<void>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(requestPersonal).mockClear();
  vi.mocked(useLocalSearchParams).mockReturnValue(section ? { section } : {});
  const host = document.createElement("div");
  const root = createRoot(host);
  const press = (name: string) =>
    act(async () => {
      const buttons = [...host.querySelectorAll("button")];
      buttons.find((x) => x.ariaLabel === name || x.textContent === name)!.click();
    });
  try {
    await act(async () => root.render(<TodayScreen />));
    await work({ host, press });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
}
const sent = () => vi.mocked(requestPersonal).mock.calls.map(([, path, action]) => [path, action]);

it("끊긴 연결 카드에서만 연결 화면을 열 수 있고, 카드는 세 개부터 보인다", () =>
  visit(undefined, async ({ host, press }) => {
    expect(host.textContent).toContain("연결 끊김메일을 확인하지 못해요.");
    expect(host.textContent).toContain("발표를 연습해요.");
    expect(host.textContent).toContain("아침 브리핑오늘 일정\n- 종일 휴가");
    expect(host.textContent).not.toContain("치과");
    await press("1개 더 보기");
    expect(host.textContent).toContain("회의 전 준비물오전 10:00 치과 준비물");
    expect(host.textContent!.match(/다시 연결/g)).toHaveLength(1);
    await press("다시 연결");
    expect(router.push).toHaveBeenCalledWith({
      pathname: "/today",
      params: { section: "connections" },
    });
    await press("발표를 연습해요. 숨기기");
    expect(sent()).toEqual([["today", { action: "hide", id: "2" }]]);
  }));

it("카드에 답하면 내 비서의 대화를 그 카드의 내용으로 열고, 보내지는 않는다", () =>
  visit(undefined, async ({ press }) => {
    const thread = {
      pathname: "/thread",
      params: { botId: "mine", spaceId: "home", name: "비서" },
    };
    const draft = () => writeComposerDraft.mock.lastCall;
    writeComposerDraft.mockClear();
    await press("비서에게 말하기");
    expect(writeComposerDraft).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenLastCalledWith(thread);
    await press("발표를 연습해요. 비서에게 답하기");
    expect(draft()).toEqual([
      "me/mine//talk",
      "오늘 화면의 카드 “발표를 연습해요.”에 답할게요. ",
      [],
    ]);
    expect(vi.mocked(router.push).mock.calls).toEqual([[thread], [thread]]);
    // 브리핑의 생일과 결제는 모델 회사로 보내지 않기로 했다.
    await press("아침 브리핑 비서에게 답하기");
    expect(draft()?.[1]).toMatch(/아침 브리핑에 답할게요/);
    expect(draft()?.[1]).not.toContain("휴가");
    expect(sent()).toEqual([]);
    // 여럿이 쓰는 공간의 비서라면 대화만 열고 카드의 글은 옮기지 않는다.
    writeComposerDraft.mockClear();
    vi.mocked(router.push).mockClear();
    home.shared = true;
    await press("발표를 연습해요. 비서에게 답하기");
    home.shared = false;
    expect(writeComposerDraft).not.toHaveBeenCalled();
    expect(vi.mocked(router.push).mock.calls).toEqual([[thread]]);
  }));

it("끝나지 않은 할 일은 세 개까지 보이고, 누르면 끝낸다", async () => {
  const task = (id: string, due = "", done = 0) => ({ id, title: `할 일 ${id}`, due, done });
  const tasks = [task("a", "2026-12-21"), task("b", "2026-12-22"), task("c"), task("d")];
  Object.assign(day, { tasks: [...tasks, task("e", "", 1)] });
  await visit(undefined, async ({ host, press }) => {
    expect(host.textContent).toContain("할 일 a기한 지남할 일 b오늘까지할 일 c할 일 모두 보기4건");
    expect(host.textContent).not.toMatch(/할 일 [de]/);
    await press("할 일 b");
    expect(sent()).toEqual([
      ["action", { action: "done", id: "b", done: true }],
      ["today", undefined],
    ]);
    await press("할 일 모두 보기");
    expect(router.push).toHaveBeenCalledWith({ pathname: "/moa", params: { record: "tasks" } });
  });
  Object.assign(day, { tasks: [] });
});

it("챙길 것은 값이 있는 줄만 보인다", async () => {
  const payment = { id: 1, name: "음악", detail: "매달 9,900원", basis: "12월 5일 메일" };
  await visit(undefined, async ({ host }) => expect(host.textContent).not.toContain("챙길 것"));
  Object.assign(day, { payments: { total: "", regular: [payment], maybe: [], hidden: [] } });
  await visit(undefined, async ({ host, press }) => {
    expect(host.textContent).toContain("챙길 것정기 결제1건");
    expect(host.textContent).not.toMatch(/하겠다고 한 일|답을 기다리는 메일/);
    await press("정기 결제");
    await press("음악 숨기기");
    expect(sent()).toEqual([["today", { action: "hidePayment", id: 1, hidden: true }]]);
  });
  Object.assign(day, { payments: undefined });
});

it("더 보기의 줄은 하나씩 따로 열리고, 개인정보를 알리는 말은 그 안에 있다", async () => {
  Object.assign(day, { meetings: [{ id: "m", title: "주간 회의", created: 0 }] });
  await visit(undefined, async ({ host, press }) => {
    expect(host.textContent).not.toMatch(/Codex|3일간 참고해요/);
    const sections = { 자료: "library", 아이디어: "ideas", 작업: "work", 기억: "memory" };
    const more = { ...sections, "최근 회의": "meetings" };
    for (const [name, section] of Object.entries({ ...more, 미니앱: "miniapps" })) {
      await press(name);
      expect(router.push).toHaveBeenLastCalledWith({ pathname: "/today", params: { section } });
    }
    await press("비서 알림");
    expect(router.push).toHaveBeenLastCalledWith("/notifications");
    await press("지난 개인 대화");
    expect(router.push).toHaveBeenLastCalledWith({ pathname: "/moa", params: { record: "home" } });
    await press("결과물");
    expect(router.push).toHaveBeenLastCalledWith("/artifacts");
  });
  await visit("memory", async ({ host }) => {
    expect(host.textContent).toContain("최근 자료는 3일간 참고해요.");
    expect(host.textContent).not.toMatch(/비서에게 말하기|더 보기/);
  });
  await visit("meetings", async ({ press }) => {
    await press("주간 회의");
    expect(router.push).toHaveBeenLastCalledWith({ pathname: "/moa", params: { record: "m" } });
  });
  Object.assign(day, { meetings: [] });
});

it("새 소식이 없으면 다음에 할 일을 하나 말해 준다", async () => {
  const { feed } = day;
  Object.assign(day, { feed: [] });
  await visit(undefined, async ({ host }) => expect(host.textContent).toContain("말해 보세요"));
  Object.assign(day, { enabled: false });
  await visit(undefined, async ({ host }) =>
    expect(host.textContent).toContain("비서 알림이 꺼져 있어요"),
  );
  Object.assign(day, { feed, enabled: true });
});

it("참가할지 묻는 카드에서 참가하고, 참가를 요청하기 전까지 그만둘 수 있다", async () => {
  const { feed } = day;
  const show = (ask: string | null, work: Parameters<typeof visit>[1]) => {
    const text = "오전 10:00 주간 회의에 들어갈까요?";
    const link = "https://meet.google.com/abc-defg-hij";
    Object.assign(day, { feed: [{ id: "m", text, at: 0, kind: "attend", link, ask }] });
    return visit(undefined, work);
  };
  const attend = (to: string) => ["today", { action: "attend", id: "m", to }];
  await show("asked", async ({ host, press }) => {
    expect(host.textContent).toMatch(
      /회의 참가.*들어갈까요\?meet.google.com\/abc-defg-hij.*참가자 동의.*답이 없으면 들어가지 않아요/,
    );
    expect(host.textContent).not.toMatch(/숨기기|비서에게 답하기/);
    await press("참가");
    await press("건너뛰기");
    expect(sent()).toEqual([attend("join"), attend("skip")]);
  });
  await show("approved", async ({ host, press }) => {
    expect(host.textContent).not.toMatch(/건너뛰기|숨기기/);
    await press("참가 취소");
    expect(sent()).toEqual([attend("skip")]);
  });
  for (const ask of ["done", "failed", null])
    await show(ask, async ({ host }) => {
      expect(host.textContent).toContain("숨기기");
      expect(host.textContent).not.toMatch(/건너뛰기|참가 취소/);
    });
  Object.assign(day, { feed });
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
    expect(host.textContent).toContain("하겠다고 한 일2건");
    expect(host.textContent).not.toContain("견적서");
    await press("하겠다고 한 일");
    expect(host.querySelector("dialog")?.textContent).toMatch(/^2개, 오늘까지 2개/);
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
    // 목표 화면도 같은 자료를 읽지만 연락처는 보지 않는다.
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

it("목표는 줄을 눌러 펼친 뒤 고치고, 지우기와 다시 확인 취소는 한 번 더 묻는다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(useLocalSearchParams).mockReturnValue({ section: "goals" });
  const goals = [{ id: "g", title: "운동하기", progress: 95 }];
  const followups = [{ id: "f", title: "항공권 값", at: 0, automatic: 1 }];
  Object.assign(day, { goals, followups, linkChief: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((node) =>
      (node.getAttribute("aria-label") ?? node.textContent)?.startsWith(label),
    );
  const press = (label: string) => act(async () => button(label)!.click());
  const sent = () => vi.mocked(requestPersonal).mock.lastCall?.[2];
  const agree = () => act(async () => vi.mocked(Alert.alert).mock.lastCall?.[2]?.[1]?.onPress?.());
  try {
    await act(async () => root.render(<TodayScreen />));
    expect(button("운동하기 +10%")).toBeUndefined();
    await press("운동하기");
    await press("운동하기 +10%");
    expect(sent()).toEqual({ action: "progress", id: "g", value: 100 });
    vi.mocked(requestPersonal).mockClear();
    await press("운동하기 삭제");
    expect(requestPersonal).not.toHaveBeenCalled();
    await agree();
    expect(sent()).toEqual({ action: "removeGoal", id: "g" });
    vi.mocked(requestPersonal).mockClear();
    await press("항공권 값");
    expect(requestPersonal).not.toHaveBeenCalled();
    await agree();
    expect(sent()).toEqual({ action: "cancelLater", id: "f" });
    writeComposerDraft.mockClear();
    await press("비서에게 부탁하기");
    expect(writeComposerDraft.mock.lastCall?.[1]).toContain("다시 봐 줘");
    // 빈 칸에는 더하기 단추가 없다.
    expect(button("목표 추가")).toBeUndefined();
    act(() => host.querySelector<HTMLElement>('[aria-label="새 목표"]')!.click());
    await press("목표 추가");
    expect(sent()).toEqual({ action: "goal", text: "고친 글" });
  } finally {
    Object.assign(day, { goals: [], followups: [], linkChief: false });
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("다시 확인할 일이 없어도, 비서가 내 자료를 볼 수 있을 때만 부탁하는 줄을 보인다", async () => {
  const row = "비서에게 부탁하기";
  const goals = (check: (text: string | null, press: (label: string) => unknown) => unknown) =>
    visit("goals", async ({ host, press }) => void (await check(host.textContent, press)));
  Object.assign(day, { linkChief: true });
  try {
    await goals(async (text, press) => {
      expect(text).toContain("다시 확인할 일");
      await press(row);
      expect(writeComposerDraft.mock.lastCall?.[1]).toContain("다시 봐 줘");
    });
    home.shared = true;
    await goals((text) => {
      expect(text).not.toContain(row);
      expect(text).toContain("혼자 쓰는 공간의 비서에게");
    });
    home.shared = false;
    Object.assign(day, { linkChief: false });
    await goals((text) => {
      expect(text).not.toContain(row);
      expect(text).toContain("내 비서가 참고하기");
    });
  } finally {
    home.shared = false;
    Object.assign(day, { linkChief: false });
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
