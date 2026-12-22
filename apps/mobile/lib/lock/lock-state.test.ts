import { describe, expect, it } from "vitest";
import type { AppLock, LockDelay } from "./lock-state";
import { nextLock } from "./lock-state";

const open = (delay: LockDelay): AppLock => ({ state: "open", delay });
const locked = (delay: LockDelay): AppLock => ({ state: "locked", delay });
const unlocking = (delay: LockDelay): AppLock => ({ state: "unlocking", delay });

describe("앱 잠금 상태", () => {
  it.each<[LockDelay, number, AppLock["state"]]>([
    ["now", 0, "locked"],
    ["1m", 59_999, "open"],
    ["1m", 60_000, "locked"],
    ["15m", 14 * 60_000, "open"],
    ["15m", 15 * 60_000, "locked"],
  ])("%s 설정에서 %i ms 뒤에 돌아오면 %s", (delay, awayMs, state) => {
    expect(nextLock(open(delay), { type: "returned", awayMs })).toEqual({ state, delay });
  });

  it("권한 창처럼 앱이 화면에서 사라지지 않았으면 바로 잠금이어도 열어 둔다", () => {
    expect(nextLock(open("now"), { type: "returned", awayMs: null })).toEqual(open("now"));
  });

  it("지난 시간이 음수이거나 셀 수 없으면 잠근다", () => {
    for (const awayMs of [-1, Number.NaN])
      expect(nextLock(open("15m"), { type: "returned", awayMs })).toEqual(locked("15m"));
  });

  it("잠겼거나 여는 중이면 금방 돌아와도 열리지 않는다", () => {
    for (const lock of [locked("15m"), unlocking("15m")])
      expect(nextLock(lock, { type: "returned", awayMs: 1 })).toEqual(lock);
  });

  it("인증에 성공해야만 열리고, 취소와 실패를 구분한다", () => {
    const lock = nextLock(locked("1m"), { type: "unlock" });
    expect(lock).toEqual(unlocking("1m"));
    expect(nextLock(lock, { type: "authenticated", result: "ok" })).toEqual(open("1m"));
    expect(nextLock(lock, { type: "authenticated", result: "cancelled" })).toEqual(locked("1m"));
    for (const problem of ["failed", "noScreenLock"] as const)
      expect(nextLock(lock, { type: "authenticated", result: problem })).toEqual({
        ...locked("1m"),
        problem,
      });
  });

  it("여는 중이 아닐 때 늦게 온 인증 결과는 무시한다", () => {
    for (const lock of [{ state: "off" } as const, locked("now")])
      expect(nextLock(lock, { type: "authenticated", result: "ok" })).toEqual(lock);
  });

  it("잠긴 채로는 시간을 바꿔 열 수 없다", () => {
    expect(nextLock(locked("now"), { type: "set", choice: "15m" })).toEqual(locked("15m"));
    expect(nextLock({ state: "off" }, { type: "set", choice: "1m" })).toEqual(open("1m"));
    expect(nextLock(open("1m"), { type: "set", choice: "off" })).toEqual({ state: "off" });
  });
});
