// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AppLock } from "../../lib/lock/lock-state";
import { AppLockGate } from "./app-lock-gate";

/** 폰에 떠 있는 창. 나중에 뜬 창이 위에 있다. */
const phone = vi.hoisted(() => ({ windows: [] as string[], lock: { state: "off" } as AppLock }));

function useWindow(name: string) {
  useEffect(() => {
    phone.windows.push(name);
    return () => {
      phone.windows = phone.windows.filter((window) => window !== name);
    };
  }, [name]);
}

vi.mock("../../lib/lock/app-lock", () => ({ useAppLock: () => phone.lock }));
vi.mock("./lock-window", () => {
  function LockScreen() {
    useWindow("잠금 화면");
    return null;
  }
  return {
    LockWindow: ({ children }: { children: ReactNode }) => (
      <>
        <LockScreen />
        {children}
      </>
    ),
  };
});

it("통화가 울리는 중에 잠겨도 통화 창이 잠금 화면 위에 있다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  function Ringing() {
    useWindow("걸려 온 통화");
    return null;
  }
  const show = (lock: AppLock) =>
    act(async () => {
      phone.lock = lock;
      root.render(
        <AppLockGate>
          <Ringing />
        </AppLockGate>,
      );
    });
  await show({ state: "open", delay: "now" });
  expect(phone.windows).toEqual(["걸려 온 통화"]);
  await show({ state: "locked", delay: "now" });
  expect(phone.windows).toEqual(["잠금 화면", "걸려 온 통화"]);
  await show({ state: "unlocking", delay: "now" });
  expect(phone.windows).toEqual(["잠금 화면", "걸려 온 통화"]);
  await show({ state: "open", delay: "now" });
  expect(phone.windows).toEqual(["걸려 온 통화"]);
  await act(async () => root.unmount());
});
