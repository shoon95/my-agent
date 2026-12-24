import { t } from "@lingui/core/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Platform, requireOptionalNativeModule } from "expo-modules-core";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { homeWidget } from "../native/home-widget";
import { notificationContent } from "../native/notification-content";
import { setAppLocked, subscribeAppState } from "../platform/app-foreground";
import type { AppLock, AuthResult, LockChoice, LockEvent } from "./lock-state";
import { isClosed, LOCK_DELAYS, nextLock } from "./lock-state";

type ScreenCover = {
  supported: boolean;
  /**
   * 켜면 최근 앱 화면에서 내용을 가리고, 앱을 떠날 때마다 스스로 `cover`한다. 켤 때 이미 앱을 떠나
   * 있으면 그때 떠난 것으로 센다.
   */
  setEnabled(enabled: boolean): Promise<void>;
  /** `uncover`할 때까지 `ABOVE_LOCK` 표시가 없는 화면과 창을 모두 숨긴다. */
  cover(): Promise<void>;
  uncover(): void;
  /** 마지막 `uncover` 뒤로 앱을 떠난 지 얼마나 됐는지. 떠난 적이 없으면 null. */
  awayMs(): number | null;
};

const native = requireOptionalNativeModule<ScreenCover>("RakazoScreenCover");
const cover = native?.supported ? native : null;

/** 화면을 가릴 수 없는 폰과 예전 설치 파일에서는 앱 잠금을 쓰지 않는다. */
export const appLockSupported = cover !== null;

// 계정이 아니라 이 폰의 설정이다. 계정을 바꾸거나 로그아웃해도 남는다.
const APP_LOCK_KEY = "rakazo.app-lock";

// 저장된 값을 읽기 전에는 잠긴 것으로 본다.
let lock: AppLock = { state: "locked", delay: "now" };
let loading: Promise<void> | undefined;
let attempt = 0;
const listeners = new Set<() => void>();

function dispatch(event: LockEvent) {
  const next = nextLock(lock, event);
  // 열린 채 시간만 바꿨으면 걷지 않는다. 걷으면 바꾸는 사이에 앱을 떠난 때가 지워진다.
  const onlyDelay = event.type === "set" && lock.state === "open" && next.state === "open";
  show(next, !isClosed(next) && !onlyDelay);
}

function show(next: AppLock, uncover = !isClosed(next)) {
  lock = next;
  if (uncover) cover?.uncover();
  setAppLocked(isClosed(next));
  for (const listener of listeners) listener();
}

export const getAppLock = () => lock;

function subscribeAppLock(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppLock() {
  return useSyncExternalStore(subscribeAppLock, getAppLock, getAppLock);
}

async function savedChoice(): Promise<LockChoice> {
  try {
    const saved = await SecureStore.getItemAsync(APP_LOCK_KEY);
    if (saved === null) return "off";
    return saved in LOCK_DELAYS ? (saved as LockChoice) : "now";
  } catch {
    return "now";
  }
}

/** 첫 화면을 그리기 전에 부른다. 잠금이 켜져 있으면 앱을 새로 켤 때마다 잠긴 채로 시작한다. */
export function loadAppLock(): Promise<void> {
  loading ??= (async () => {
    subscribeAppState((state) => {
      if (state === "active" && lock.state !== "off")
        dispatch({ type: "returned", awayMs: cover?.awayMs() ?? null });
    });
    const choice = cover ? await savedChoice() : "off";
    if (choice === "off") {
      // 잠긴 채 로그아웃하면 같은 화면에서 앱만 다시 불러와, 켜 둔 가리기가 남아 있다.
      void cover?.setEnabled(false);
      show({ state: "off" });
      void showNotificationContent();
    } else {
      show({ state: "locked", delay: choice });
      await cover?.cover();
      await cover?.setEnabled(true);
    }
  })();
  return loading;
}

/** 생체 인증이 없거나 실패하면 폰의 화면 잠금 비밀번호로 이어진다. */
async function authenticate(): Promise<AuthResult> {
  try {
    const { authenticateAsync, cancelAuthenticate } = await import("expo-local-authentication");
    // 앱을 떠나 답을 받지 못한 인증이 남아 있으면 새 인증이 거절된다. 아이폰은 스스로 거둔다.
    if (Platform.OS === "android") await cancelAuthenticate();
    const result = await authenticateAsync({
      promptMessage: t`Confirm it's you`,
      cancelLabel: t`Cancel`,
      requireConfirmation: false,
    });
    if (result.success) return "ok";
    switch (result.error) {
      case "not_enrolled":
      case "passcode_not_set":
        return "noScreenLock";
      case "user_cancel":
      case "system_cancel":
      case "app_cancel":
        return "cancelled";
      default:
        return "failed";
    }
  } catch {
    return "failed";
  }
}

export async function unlockApp() {
  const current = ++attempt;
  dispatch({ type: "unlock" });
  if (lock.state !== "unlocking") return;
  const result = await authenticate();
  if (current === attempt) dispatch({ type: "authenticated", result });
}

/**
 * 바꿀 때마다 먼저 인증한다. 열 수 없는 폰에서 켜지지 않고, 열린 폰을 잠깐 든 사람이 끄지 못한다.
 * 화면 잠금을 없앤 폰에서는 인증할 수 없어 끄기만 된다. 없앨 때 폰이 이미 본인인지 물었다.
 */
export async function setAppLock(choice: LockChoice): Promise<AuthResult> {
  if (isClosed(lock)) return "cancelled";
  if (lock.state !== "off" || choice !== "off") {
    const result = await authenticate();
    if (result !== "ok" && !(result === "noScreenLock" && choice === "off")) return result;
  }
  if (choice === "off") {
    await SecureStore.deleteItemAsync(APP_LOCK_KEY);
    await turnOff();
    await showNotificationContent();
    return "ok";
  }
  // 새로 켤 때는 잠금부터 켜고 홈 화면 위젯을 지운다. 저장하는 사이 앱을 나가도 가려지고, 위젯이 일정
  // 제목을 다시 보이지 않는다. 이미 켜져 있으면 저장할 때까지 앞의 시간으로 잠근다.
  const wasOff = lock.state === "off";
  if (wasOff) {
    // `uncover`를 먼저 부른다. 거꾸로면 가리기를 켜는 사이에 앱을 떠난 때가 지워진다.
    dispatch({ type: "set", choice });
    await cover?.setEnabled(true);
  }
  try {
    if (wasOff) await homeWidget?.clear();
    await SecureStore.setItemAsync(APP_LOCK_KEY, choice);
  } catch (error) {
    if (wasOff) await turnOff();
    throw error;
  }
  if (!wasOff) dispatch({ type: "set", choice });
  return "ok";
}

async function turnOff() {
  await cover?.setEnabled(false);
  dispatch({ type: "set", choice: "off" });
}

/**
 * 잠금이 꺼져 있으면 알림은 늘 내용을 보인다. 알림을 그리는 네이티브는 잠금을 모르고 보여도 되는지만
 * 안다. 되돌리지 못하면 가린 채로 남고, 앱을 다시 켤 때 또 해 본다.
 */
const showNotificationContent = () =>
  bestEffort("show notification content", notificationContent?.setShowsContent(true));

/** 알림에 내용을 보이는지. 잠금이 꺼져 있거나 가릴 수 없는 앱이면 정할 것이 없어 null이다. */
export const notificationContentShown = () =>
  lock.state === "off" ? null : (notificationContent?.showsContent() ?? null);

/** 가리는 것은 바로 하고, 다시 보이려면 인증한다. 열린 폰을 잠깐 든 사람이 보이게 하지 못한다. */
export async function setNotificationContentShown(shown: boolean): Promise<AuthResult> {
  if (isClosed(lock)) return "cancelled";
  if (shown) {
    const result = await authenticate();
    if (result !== "ok") return result;
  }
  await notificationContent?.setShowsContent(shown);
  return "ok";
}

/** 잠긴 화면에서 로그아웃한 뒤 부른다. 화면 잠금을 없앤 폰에서 다시 갇히지 않게 잠금도 지운다. */
export async function forgetAppLock() {
  await bestEffort("forget app lock", SecureStore.deleteItemAsync(APP_LOCK_KEY));
}
