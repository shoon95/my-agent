// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useLockedSignOut, useUnlockPrompt } from "./lock-screen";

const mocks = vi.hoisted(() => ({
  phone: {
    active: true,
    call: null as object | null,
    ringing: null as object | null,
    answering: false,
  },
  unlockApp: vi.fn(async () => undefined),
  forgetAppLock: vi.fn(async () => undefined),
  signOut: vi.fn(async (_options: { allAccounts: boolean }) => undefined),
  reloadAppAsync: vi.fn(async () => undefined),
  losesUnsentSends: vi.fn(async () => true),
}));

vi.mock("expo", () => ({ reloadAppAsync: mocks.reloadAppAsync }));
vi.mock("./app-lock", () => mocks);
vi.mock("../auth/api-auth", () => mocks);
vi.mock("../thread/send/unsent-send-warning", () => mocks);
vi.mock("../platform/app-foreground", () => ({ useAppActive: () => mocks.phone.active }));
vi.mock("../calls/call-session", () => ({
  useCallSession: () => mocks.phone.call,
  endCallBeforeSessionEnd: async () => undefined,
}));
vi.mock("../calls/incoming-calls", () => ({
  subscribeIncomingCalls: () => () => undefined,
  getIncomingCall: () => mocks.phone.ringing,
  isAnsweringCall: () => mocks.phone.answering,
}));

it("통화가 끝나면 한 번만 저절로 묻고, 취소한 뒤 돌아와도 다시 묻지 않는다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  function Prompt({ leaving }: { leaving: boolean }) {
    useUnlockPrompt(leaving);
    return null;
  }
  const show = (change: Partial<typeof mocks.phone>, leaving = false) =>
    act(async () => {
      Object.assign(mocks.phone, change);
      root.render(<Prompt leaving={leaving} />);
    });
  await show({ answering: true });
  await show({ answering: false, ringing: {} });
  await show({ ringing: null, call: {} });
  // 통화를 끊고 로그아웃하는 중이다.
  await show({ call: null }, true);
  await show({ call: {} });
  expect(mocks.unlockApp).not.toHaveBeenCalled();
  await show({ call: null });
  await show({ active: false });
  await show({ active: true });
  expect(mocks.unlockApp).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

it("잠금 화면 안에서 로그아웃을 묻고, 실패하면 그 자리에 이유를 남긴다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let screen!: ReturnType<typeof useLockedSignOut>;
  function Screen() {
    screen = useLockedSignOut();
    return null;
  }
  await act(async () => root.render(<Screen />));
  await act(() => screen.ask());
  expect(screen.leaving).toEqual({ losesUnsent: true });
  await act(async () => screen.cancel());
  expect(screen.leaving).toBeNull();
  await act(() => screen.confirm());
  expect(mocks.signOut).not.toHaveBeenCalled();

  await act(() => screen.ask());
  mocks.signOut.mockRejectedValueOnce(new Error("offline"));
  await act(() => screen.confirm());
  expect(screen.leaving).toEqual({ losesUnsent: true, error: new Error("offline") });
  expect(mocks.forgetAppLock).not.toHaveBeenCalled();
  expect(mocks.reloadAppAsync).not.toHaveBeenCalled();

  await act(() => screen.confirm());
  expect(mocks.signOut).toHaveBeenLastCalledWith({ allAccounts: true });
  expect(mocks.forgetAppLock).toHaveBeenCalledTimes(1);
  expect(mocks.reloadAppAsync).toHaveBeenCalledTimes(1);
  expect(screen.leaving).toEqual({ losesUnsent: true, busy: true });
  await act(async () => root.unmount());
});
