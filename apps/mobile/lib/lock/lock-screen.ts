import { reloadAppAsync } from "expo";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { signOut } from "../auth/api-auth";
import { endCallBeforeSessionEnd, useCallSession } from "../calls/call-session";
import { getIncomingCall, isAnsweringCall, subscribeIncomingCalls } from "../calls/incoming-calls";
import { useAppActive } from "../platform/app-foreground";
import { losesUnsentSends } from "../thread/send/unsent-send-warning";
import { forgetAppLock, unlockApp } from "./app-lock";

/**
 * 잠금 화면이 뜨면 한 번만 저절로 묻는다. 취소할 때마다 다시 물으면 로그아웃을 누를 수 없다.
 * 통화가 울리거나 이어지는 동안, 알림에서 받은 통화를 찾는 동안, 로그아웃하는 동안에는 묻지 않는다.
 */
export function useUnlockPrompt(leaving = false) {
  const active = useAppActive();
  const call = useCallSession();
  const calling = useSyncExternalStore(subscribeIncomingCalls, isCallComing, isCallComing);
  const ready = active && !call && !calling && !leaving;
  const asked = useRef(false);
  useEffect(() => {
    if (!ready || asked.current) return;
    asked.current = true;
    void unlockApp();
  }, [ready]);
}

const isCallComing = () => getIncomingCall() !== null || isAnsweringCall();

type Leaving = { losesUnsent: boolean; busy?: boolean; error?: unknown };

/** 잠긴 동안에는 Alert가 보이지 않아, 로그아웃할지 묻고 실패를 알리는 것도 잠금 화면 안에서 한다. */
export function useLockedSignOut() {
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  async function confirm() {
    if (!leaving || leaving.busy) return;
    const { losesUnsent } = leaving;
    setLeaving({ losesUnsent, busy: true });
    try {
      await signOutWhileLocked();
    } catch (error) {
      setLeaving({ losesUnsent, error });
    }
  }
  return {
    leaving,
    ask: async () => setLeaving({ losesUnsent: await losesUnsentSends() }),
    cancel: () => setLeaving(null),
    confirm,
  };
}

/** 열 수 없게 된 폰에서 나가는 길. 화면에 남은 대화까지 버리고 로그인 화면에서 새로 시작한다. */
async function signOutWhileLocked() {
  await endCallBeforeSessionEnd();
  await signOut({ allAccounts: true });
  await forgetAppLock();
  await reloadAppAsync("signed-out-while-locked");
}
