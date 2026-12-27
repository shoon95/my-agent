// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActionError } from "../../lib/meetings/personal-api";
import { DeviceSources } from "./DeviceSources";
import type { MailKeeper } from "./MailConnect";
import { mailReading } from "./mail-reading";

const phone = vi.hoisted(() => ({
  base: "https://example.test",
  mailAlertsEnabled: vi.fn(),
  enableMailAlerts: vi.fn(),
  mailPasswordKept: vi.fn(),
  keepMailPassword: vi.fn(),
  assistantContact: vi.fn(),
  today: vi.fn(),
  live: vi.fn(),
  alert: vi.fn(),
  connect: vi.fn(),
  back: (_: string) => {},
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => phone }));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  Alert: { alert: phone.alert },
  TextInput: () => null,
  AppState: {
    addEventListener: (_: string, back: (state: string) => void) => {
      phone.back = back;
      return { remove: vi.fn() };
    },
  },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  Text: ({ children }: { children: ReactNode }) => createElement("span", null, children),
  Switch: ({
    value,
    disabled,
    onValueChange,
  }: {
    value: boolean;
    disabled: boolean;
    onValueChange: (v: boolean) => void;
  }) =>
    createElement(
      "button",
      { type: "button", disabled, onClick: () => onValueChange(!value) },
      "메일",
    ),
}));
vi.mock("../../lib/notifications/live-notifications", () => ({
  getLiveNotificationSettings: async () => ({ messages: true }),
  setLiveNotificationSettings: phone.live,
}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/api/api", () => ({
  selectedSpaceId: () => "one",
  currentApiBase: () => phone.base,
  captureApiRequestContext: async () => ({
    sessionGeneration: 1,
    apiBase: "https://example.test",
    headers: { authorization: "Bearer fixture" },
  }),
}));
vi.mock("../../lib/meetings/personal-api", () => ({
  ActionError: class extends Error {},
  mailTimeout: 70000,
  requestPersonal: phone.today,
}));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: (p: { label: string; onPress: () => void; disabled: boolean }) =>
    createElement("a", { onClick: p.onPress, "aria-disabled": !!p.disabled }, p.label),
}));
vi.mock(
  "../settings/settings-group",
  async () => (await import("./settings-rows.test-support")).settingsRows,
);
vi.mock("./MailBrowser", () => ({
  MailBrowser: ({ connected }: { connected: boolean }) => (connected ? null : "메일 설정 맡기기"),
}));
vi.mock("./MailConnect", () => ({
  MailConnect: (props: object) => {
    phone.connect(props);
    return null;
  },
}));

const base = "https://example.test";
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  phone.mailAlertsEnabled.mockResolvedValue(false);
  phone.mailPasswordKept.mockResolvedValue(true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const link = Array.from(host.querySelectorAll<HTMLElement>("a, button")).find(
    (a) => a.textContent === label,
  );
  expect(link, label).toBeDefined();
  await act(async () => link!.click());
}
async function open(mailbox: object) {
  phone.today.mockResolvedValue({ enabled: true, mailbox: { last: 0, error: "", ...mailbox } });
  await act(async () => root.render(<DeviceSources part="naver" />));
}

it("서버 상태가 도착하지 않아도 연결된 기기의 중요 메일 알림을 끌 수 있다", async () => {
  phone.today.mockReturnValue(new Promise(() => {}));
  phone.mailAlertsEnabled.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await act(async () => root.render(<DeviceSources part="naver" />));
  expect(phone.today).toHaveBeenCalled();
  const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(toggle?.disabled).toBe(false);
  await act(async () => toggle!.click());
  expect(phone.enableMailAlerts).toHaveBeenCalledWith(base, "fixture", false);
  expect(host.querySelector('[role="switch"]')).toBeNull();
});

it("폰 보관을 모르는 이전 서버와 https가 아닌 서버에는 기존 연결만 쓴다", async () => {
  await open({ connected: false });
  expect(phone.connect.mock.lastCall![0].keeper).toBeUndefined();
  act(() => root.unmount());
  root = createRoot(host);
  phone.base = "http://192.168.0.2";
  // 폰은 https가 아닌 주소의 알림 설정을 거절한다.
  phone.enableMailAlerts.mockRejectedValue(new Error());
  await open({ connected: false, keeper: null });
  phone.base = base;
  expect(phone.connect.mock.lastCall![0].keeper).toBeUndefined();
  expect(host.textContent).not.toContain("다시 확인해 주세요");
});

it("연결되지 않은 채 남은 비밀번호는 지우고, 연결하는 중에는 건드리지 않는다", async () => {
  phone.mailPasswordKept.mockResolvedValue(false);
  await open({ connected: false, keeper: null });
  phone.mailPasswordKept.mockResolvedValue(true);
  const back = () => act(async () => phone.back("active"));
  const { onBusy } = phone.connect.mock.lastCall![0];
  await act(async () => onBusy(true));
  await back();
  expect(phone.keepMailPassword).not.toHaveBeenCalled();
  phone.today.mockResolvedValueOnce({ mailbox: { connected: false, keeper: null, busy: true } });
  await act(async () => onBusy(false));
  expect(phone.keepMailPassword).not.toHaveBeenCalled();
  await back();
  expect(phone.keepMailPassword).toHaveBeenCalledWith(base, "fixture", "");
});

it("다른 곳에서 해제한 메일은 연결 목록만 열어도 이 폰에서 지우고 알림을 끈다", async () => {
  phone.mailPasswordKept.mockResolvedValue(true);
  phone.today.mockResolvedValue({ mailbox: { connected: false, keeper: null } });
  await act(async () => root.render(<DeviceSources part="list" />));
  expect(phone.keepMailPassword).toHaveBeenCalledWith(base, "fixture", "");
  expect(phone.enableMailAlerts).toHaveBeenCalledWith(base, "fixture", false);
  expect(host.textContent).toBe("");
});

it("목록이 늦게 받은 옛 상태로는 상세에서 막 끝낸 연결을 지우지 않는다", async () => {
  const late = deferred<object>();
  phone.today.mockReturnValueOnce(late.promise);
  await act(async () => root.render(<DeviceSources part="list" />));
  const detail = createRoot(document.createElement("div"));
  phone.mailPasswordKept.mockResolvedValue(false);
  phone.today.mockResolvedValue({
    enabled: true,
    mailbox: { connected: false, keeper: null, busy: true },
  });
  await act(async () => detail.render(<DeviceSources part="naver" />));
  const { onBusy } = phone.connect.mock.lastCall![0];
  await act(async () => onBusy(true));
  await act(async () => onBusy(false));
  phone.today.mockResolvedValue({ mailbox: { connected: true, keeper: "phone" } });
  await act(async () => late.resolve({ mailbox: { connected: false, keeper: null } }));
  expect(phone.keepMailPassword).not.toHaveBeenCalled();
  expect(phone.enableMailAlerts).not.toHaveBeenCalled();
  act(() => detail.unmount());
});

it("연결하는 동안 상세를 닫았다가 다시 열어도 끝나면 새 상태를 보인다", async () => {
  await open({ connected: false, keeper: null });
  const { onBusy } = phone.connect.mock.lastCall![0];
  await act(async () => onBusy(true));
  await act(async () => root.render(null));
  await act(async () => root.render(<DeviceSources part="naver" />));
  expect(host.textContent).not.toContain("연결 해제");
  phone.today.mockResolvedValue({ mailbox: { connected: true, keeper: "phone" } });
  await act(async () => onBusy(false));
  expect(host.textContent).toContain("연결 해제");
});

it("연락처를 고른 뒤 다른 글로 바꾸면 문자로 보내 인증과 금융 검사를 받는다", async () => {
  phone.assistantContact.mockResolvedValue("김민지(회사)님\n010-0000-0000");
  phone.today.mockResolvedValue({});
  await act(async () => root.render(<DeviceSources part="phone" />));
  expect(phone.today).not.toHaveBeenCalled();
  const sends = async (text: string, kind: string) => {
    await click("연락처에서 고르기");
    const box = host.querySelector<HTMLTextAreaElement>("textarea, input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("비서에게 전달");
    expect(phone.today).toHaveBeenLastCalledWith(
      1,
      "today",
      expect.objectContaining({ kind, text }),
      undefined,
    );
  };
  await sends("김민지", "contact");
  await sends("김민지님 01000000000", "contact");
  await sends("김민지님 0000-0000-0000-0000", "sms");
  await sends("은행 입금 안내", "sms");
});

it("자동 제안을 끈 사람에게는 알림을 켜지 않고 켜는 방법을 알린다", async () => {
  await open({ connected: false, keeper: null });
  const { onConnected } = phone.connect.mock.lastCall![0];
  await act(async () => onConnected({ enabled: false, mailbox: { connected: true } }));
  expect(phone.enableMailAlerts).not.toHaveBeenCalledWith(base, "fixture", true);
  expect(host.textContent).toContain("자동 제안을 켜면");
});

it("연결하면 이 폰에 저장하고 중요 메일 알림을 기본으로 켠다", async () => {
  await open({ connected: false, keeper: null });
  const { keeper, onConnected } = phone.connect.mock.lastCall![0] as {
    keeper: MailKeeper;
    onConnected: (result: object) => Promise<void>;
  };
  await act(async () => keeper.prepare());
  expect(phone.live).toHaveBeenCalledWith(
    { messages: true, liveConnection: true },
    base,
    "fixture",
    "one",
  );
  await act(async () => keeper.keep("phoneOnlySecret"));
  expect(phone.keepMailPassword).toHaveBeenCalledWith(base, "fixture", "phoneOnlySecret");
  await act(async () => onConnected({ mailbox: { connected: true, keeper: "phone" } }));
  expect(phone.enableMailAlerts).toHaveBeenCalledWith(base, "fixture", true);
  expect(host.textContent).toContain("중요한 메일이 오면 알려드릴게요");
});

it("폰에 둔 비밀번호로 확인할 때는 실시간 연결을 먼저 켜고 오래 기다린다", async () => {
  await open({ connected: true, keeper: "phone" });
  expect(host.textContent).toContain(mailReading);
  await click("메일 확인");
  expect(phone.live).toHaveBeenCalledOnce();
  expect(phone.today).toHaveBeenLastCalledWith(
    1,
    "today",
    { action: "checkMail", query: "" },
    70000,
  );
});

it("메일을 확인하지 못하면 화면을 다시 열지 않아도 메일 설정을 맡길 수 있다", async () => {
  await open({ connected: true, keeper: "phone" });
  expect(host.textContent).not.toContain("메일 설정 맡기기");
  phone.today.mockRejectedValueOnce(new ActionError("네이버 메일 설정을 확인해 주세요."));
  await click("메일 확인");
  expect(host.textContent).toContain("메일 설정 맡기기");
});

it("연결을 해제하면 이 폰의 비밀번호를 지우고 중요 메일 알림도 끈다", async () => {
  await open({ connected: true, keeper: "phone" });
  await click("연결 해제");
  expect(phone.keepMailPassword).not.toHaveBeenCalled();
  await act(async () => phone.alert.mock.calls[0]![2][1].onPress());
  expect(phone.keepMailPassword).toHaveBeenCalledWith(base, "fixture", "");
  expect(phone.enableMailAlerts).toHaveBeenCalledExactlyOnceWith(base, "fixture", false);
});

it.each([
  ["켜 둔", true],
  // 실시간 연결을 끄면 저장된 알림이 있어도 꺼짐으로 읽힌다. 남겨 두면 다시 켤 때 되살아난다.
  ["실시간 연결을 꺼서 꺼진 것으로 읽히는", false],
])("다른 곳에서 연결을 해제했으면 돌아왔을 때 이 폰의 %s 알림도 끈다", async (_, enabled) => {
  phone.mailPasswordKept.mockResolvedValue(false);
  phone.mailAlertsEnabled.mockResolvedValue(enabled);
  await open({ connected: true, keeper: "phone" });
  const back = (mailbox: object) => {
    phone.today.mockResolvedValueOnce({ mailbox });
    return act(async () => phone.back("active"));
  };
  await back({ connected: false, busy: true });
  expect(phone.enableMailAlerts).not.toHaveBeenCalled();
  await back({ connected: false, busy: false });
  expect(phone.enableMailAlerts).toHaveBeenCalledExactlyOnceWith(base, "fixture", false);
});

it("비밀번호가 다른 폰에 있으면 이 폰에서는 확인할 수 없다고 알린다", async () => {
  phone.mailPasswordKept.mockResolvedValue(false);
  await open({ connected: true, keeper: "phone" });
  expect(host.textContent).toContain("이 폰에 없어");
});
