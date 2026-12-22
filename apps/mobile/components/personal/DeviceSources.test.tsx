// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DeviceSources } from "./DeviceSources";

const phone = vi.hoisted(() => ({
  mailAlertsEnabled: vi.fn(),
  enableMailAlerts: vi.fn(),
  today: vi.fn(),
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => phone }));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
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
vi.mock("../../lib/notifications/live-notifications", () => ({}));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/api/api", () => ({
  captureApiRequestContext: async () => ({
    sessionGeneration: 1,
    apiBase: "https://example.test",
    headers: { authorization: "Bearer fixture" },
  }),
}));
vi.mock("../../lib/meetings/personal-api", () => ({ requestPersonal: phone.today }));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../native/native-action-button", () => ({ NativeActionButton: () => null }));
vi.mock("./MailBrowser", () => ({ MailBrowser: () => null }));

it("서버 상태가 도착하지 않아도 연결된 기기의 중요 메일 알림을 끌 수 있다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    phone.today.mockReturnValue(new Promise(() => {}));
    phone.mailAlertsEnabled.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await act(async () => root.render(<DeviceSources />));
    expect(phone.today).toHaveBeenCalled();
    const toggle = host.querySelector("button");
    expect(toggle?.disabled).toBe(false);
    await act(async () => toggle!.click());
    expect(phone.enableMailAlerts).toHaveBeenCalledWith("https://example.test", "fixture", false);
    expect(host.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
