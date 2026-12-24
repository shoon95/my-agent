import type { ReactNode } from "react";
import { useAppLock } from "../../lib/lock/app-lock";
import { isClosed } from "../../lib/lock/lock-state";
import { LockWindow } from "./lock-window";

/**
 * 잠긴 동안 앱 전체를 덮는다. 앱 화면은 아래에 그대로 있어 보내던 글과 업로드가 이어진다.
 * `children`은 잠긴 채로도 받을 수 있는 걸려 온 통화다. 울리던 중에 잠기면 자리가 바뀌어 통화 창이
 * 잠금 화면 위에 다시 뜬다.
 */
export function AppLockGate({ children }: { children: ReactNode }) {
  const lock = useAppLock();
  return isClosed(lock) ? <LockWindow lock={lock}>{children}</LockWindow> : children;
}
