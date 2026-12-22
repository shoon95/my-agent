/**
 * 잠겨 있어도 보여 줄 창의 맨 바깥 View에 붙이는 `nativeID`. 폰이 이 표시가 없는 창은 풀 때까지 숨긴다.
 * Alert에는 붙일 수 없으니, 잠긴 동안 물을 것은 표시한 창 안에서 묻는다.
 */
export const ABOVE_LOCK = "above-app-lock";

/** 앱을 떠나고 이만큼 지난 뒤 돌아오면 잠근다. */
export const LOCK_DELAYS = { now: 0, "1m": 60_000, "15m": 15 * 60_000 } as const;
export type LockDelay = keyof typeof LOCK_DELAYS;
export type LockChoice = LockDelay | "off";

export type AuthResult = "ok" | "cancelled" | "failed" | "noScreenLock";

export type AppLock =
  | { state: "off" }
  | { state: "locked"; delay: LockDelay; problem?: "failed" | "noScreenLock" }
  | { state: "unlocking"; delay: LockDelay }
  | { state: "open"; delay: LockDelay };

export type LockEvent =
  /** 앱으로 돌아왔다. 권한 창처럼 앱이 화면에서 사라지지 않았으면 `awayMs`는 null이다. */
  | { type: "returned"; awayMs: number | null }
  | { type: "unlock" }
  | { type: "authenticated"; result: AuthResult }
  /** 인증하고 바꾼 설정. */
  | { type: "set"; choice: LockChoice };

export function nextLock(lock: AppLock, event: LockEvent): AppLock {
  switch (event.type) {
    case "returned": {
      if (lock.state !== "open" || event.awayMs === null) return lock;
      const stillOpen = event.awayMs >= 0 && event.awayMs < LOCK_DELAYS[lock.delay];
      return stillOpen ? lock : { state: "locked", delay: lock.delay };
    }
    case "unlock":
      return lock.state === "locked" ? { state: "unlocking", delay: lock.delay } : lock;
    case "authenticated": {
      if (lock.state !== "unlocking") return lock;
      const { delay } = lock;
      if (event.result === "ok") return { state: "open", delay };
      if (event.result === "cancelled") return { state: "locked", delay };
      return { state: "locked", delay, problem: event.result };
    }
    case "set":
      if (event.choice === "off") return { state: "off" };
      // 인증하는 사이에 잠겼으면, 시간은 바꿔도 잠긴 채로 둔다.
      return lock.state === "off" || lock.state === "open"
        ? { state: "open", delay: event.choice }
        : { ...lock, delay: event.choice };
  }
}

export function isClosed(lock: AppLock) {
  return lock.state === "locked" || lock.state === "unlocking";
}
