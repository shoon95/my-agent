import type { ReactNode } from "react";
import { Fragment } from "react";
import { useAppLock } from "../../lib/lock/app-lock";
import { isClosed } from "../../lib/lock/lock-state";
import { LockWindow } from "./lock-window";

/**
 * 잠긴 동안 앱 전체를 덮는다. 앱 화면은 아래에 그대로 있어 보내던 글과 업로드가 이어진다.
 * `children`은 잠긴 채로도 받을 수 있는 걸려 온 통화다.
 */
export function AppLockGate({ children }: { children: ReactNode }) {
  const lock = useAppLock();
  const closed = isClosed(lock);
  return (
    <>
      {closed ? <LockWindow lock={lock} /> : null}
      {/* 나중에 뜬 창이 위로 간다. 울리던 중에 잠기면 통화 창을 다시 띄운다. */}
      <Fragment key={closed ? "locked" : "open"}>{children}</Fragment>
    </>
  );
}
