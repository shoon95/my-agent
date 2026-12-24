import { useSyncExternalStore } from "react";
import type { AppStateStatus } from "react-native";
import { AppState } from "react-native";

/** iOS passes through "inactive" for system overlays; only a real background pauses work. */
export function isForegroundState(state: string | null | undefined): boolean {
  return state !== "background";
}

export function subscribeAppState(listener: (state: AppStateStatus) => void) {
  const subscription = AppState.addEventListener("change", listener);
  return () => subscription.remove();
}

export const currentForeground = () => isForegroundState(AppState.currentState);

/** Whether the app is on screen, for live work that should stop while it is backgrounded. */
export function useAppForeground(): boolean {
  return useSyncExternalStore(subscribeAppState, currentForeground, currentForeground);
}

/** Wait for the app to become active again after an OS permission dialog. */
export function useAppActive(): boolean {
  return useSyncExternalStore(subscribeAppState, currentActive, currentActive);
}

export const currentActive = () => AppState.currentState === "active";

/** How long to wait for the app to come back from a permission prompt. */
const RETURN_FROM_PROMPT_MS = 1_000;

/** Android reports a permission prompt as background, and can answer it before the app is back. */
export function returnedFromPrompt(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const unsubscribe = subscribeAppState((state) => {
      if (state === "active") done();
    });
    const timer = setTimeout(done, RETURN_FROM_PROMPT_MS);
  });
}

let locked = false;
const lockListeners = new Set<() => void>();

/** 앱 잠금이 화면을 덮거나 걷을 때 알린다. */
export function setAppLocked(next: boolean) {
  if (locked === next) return;
  locked = next;
  for (const listener of lockListeners) listener();
}

export const isAppLocked = () => locked;

/** 사용자가 앱 내용을 보고 있는지. 읽음 처리와 알림 지우기는 잠금 화면만 볼 때 하지 않는다. */
export const isAppVisible = () => currentActive() && !locked;

/** 앱을 떠나거나 돌아올 때와 마찬가지로, 잠기거나 풀릴 때도 부른다. */
export function subscribeAppVisible(listener: (visible: boolean) => void) {
  const lockChanged = () => listener(isAppVisible());
  lockListeners.add(lockChanged);
  const unsubscribe = subscribeAppState((state) => listener(state === "active" && !locked));
  return () => {
    lockListeners.delete(lockChanged);
    unsubscribe();
  };
}
