import { deferred, flush } from "@rakazo/core/test-async";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const updates = vi.hoisted(() => ({
  isEnabled: true,
  createdAt: new Date("2026-10-22T09:30:15Z") as Date | null,
  checkForUpdateAsync: vi.fn<
    () => Promise<{ isAvailable: boolean; isRollBackToEmbedded?: boolean }>
  >(async () => ({ isAvailable: false, isRollBackToEmbedded: false })),
  fetchUpdateAsync: vi.fn<() => Promise<{ isNew: boolean; isRollBackToEmbedded?: boolean }>>(
    async () => ({ isNew: true, isRollBackToEmbedded: false }),
  ),
  reloadAsync: vi.fn<() => Promise<void>>(async () => {}),
  latestContext: { isUpdatePending: false },
}));
const getInstallSource = vi.hoisted(() => vi.fn<() => Promise<string | null>>());
const requireOptionalNativeModule = vi.hoisted(() =>
  vi.fn<() => { getInstallSource: typeof getInstallSource } | null>(),
);
/** 알림이나 링크를 눌렀을 때 불리는 것들. */
const opens = vi.hoisted(() => new Map<string, () => void>());
const onOpen = vi.hoisted(() => (how: string, listener: () => void) => {
  opens.set(how, listener);
  return { remove: () => opens.delete(how) };
});
const rn = vi.hoisted(() => {
  const listeners: Array<(state: string) => void> = [];
  return {
    listeners,
    Alert: { alert: vi.fn() },
    AppState: {
      currentState: "active",
      addEventListener: vi.fn((_type: string, listener: (state: string) => void) => {
        listeners.push(listener);
        return { remove: () => listeners.splice(listeners.indexOf(listener), 1) };
      }),
    },
    Linking: {
      openURL: vi.fn(async () => true),
      addEventListener: onOpen,
    },
    Platform: { OS: "ios", constants: { Model: "Test Phone 1" } },
  };
});

vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule }));
vi.mock("expo-notifications", () => ({
  addNotificationResponseReceivedListener: (listener: () => void) => onOpen("tap", listener),
}));
vi.mock("expo-updates", () => updates);
vi.mock("react-native", () => rn);
vi.mock("./api", () => ({ configureClientBuild: vi.fn() }));

import { ANDROID_APK_URL, ANDROID_APP_STORE_URL, IOS_APP_STORE_URL } from "@rakazo/contracts";
import { holdReload } from "../platform/reload-hold";
import {
  AWAY_RELOAD_MS,
  applyAvailableUpdate,
  applyRequiredUpdate,
  canReloadForRecovery,
  clientBuildHeaders,
  FOREGROUND_UPDATE_CHECK_MS,
  mobileClientBuild,
  noteClientUpdateRequired,
  RETURN_SETTLE_MS,
  reloadAppForRecovery,
  watchForegroundUpdates,
} from "./client-update";

afterEach(() => {
  rn.Platform.OS = "ios";
  updates.checkForUpdateAsync
    .mockReset()
    .mockResolvedValue({ isAvailable: false, isRollBackToEmbedded: false });
  updates.fetchUpdateAsync
    .mockReset()
    .mockResolvedValue({ isNew: true, isRollBackToEmbedded: false });
  updates.reloadAsync.mockReset().mockResolvedValue(undefined);
  updates.isEnabled = true;
  updates.createdAt = new Date("2026-10-22T09:30:15Z");
  vi.clearAllMocks();
  requireOptionalNativeModule.mockReset().mockReturnValue({ getInstallSource });
  getInstallSource.mockReset();
});

function alertButtons() {
  return rn.Alert.alert.mock.calls.at(-1)?.[2] as Array<{ text: string; onPress: () => void }>;
}

function pressUpdate() {
  alertButtons()[0]?.onPress();
}

describe("mobile client build", () => {
  it("names the running bundle by when its update was created", () => {
    expect(mobileClientBuild()).toBe("20261022093015");
    expect(clientBuildHeaders()).toEqual({
      "x-rakazo-client-build": "mobile/20261022093015",
      "x-rakazo-mobile-app": "ios",
      "user-agent": "Rakazo/0 (iPhone; iOS)",
    });
  });

  it("names no build where expo-updates is off", () => {
    updates.isEnabled = false;
    expect(clientBuildHeaders()).not.toHaveProperty("x-rakazo-client-build");
    expect(clientBuildHeaders("1.2.3")).not.toHaveProperty("x-rakazo-client-build");
    updates.isEnabled = true;
    updates.createdAt = null;
    expect(mobileClientBuild()).toBeNull();
  });
});

it("tells the server which phone it is, for the list of signed-in devices", () => {
  updates.isEnabled = false;
  rn.Platform.OS = "android";
  expect(clientBuildHeaders("1.2.3")).toEqual({
    "x-rakazo-mobile-app": "android/1.2.3",
    "user-agent": "Rakazo/1.2.3 (Test Phone 1; Android)",
  });
});

describe("update required", () => {
  it("shows one alert, then applies an available update and reloads", async () => {
    rn.Platform.OS = "android";
    updates.checkForUpdateAsync.mockResolvedValueOnce({ isAvailable: true });
    noteClientUpdateRequired();
    noteClientUpdateRequired();
    expect(rn.Alert.alert).toHaveBeenCalledOnce();
    expect(rn.Alert.alert.mock.calls[0]?.[0]).toBe("Update required");
    expect(rn.Alert.alert.mock.calls[0]?.[3]).toEqual({ cancelable: false });
    pressUpdate();
    await flush();
    expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(updates.reloadAsync).toHaveBeenCalledOnce();
    expect(requireOptionalNativeModule).not.toHaveBeenCalled();
    expect(rn.Linking.openURL).not.toHaveBeenCalled();
  });

  it("opens Google Play for an install from Google Play", async () => {
    rn.Platform.OS = "android";
    getInstallSource.mockResolvedValueOnce("play");
    noteClientUpdateRequired();
    pressUpdate();
    await flush();
    expect(rn.Linking.openURL).toHaveBeenCalledExactlyOnceWith(ANDROID_APP_STORE_URL);
  });

  it("opens the GitHub APK for a known sideload", async () => {
    rn.Platform.OS = "android";
    getInstallSource.mockResolvedValueOnce("apk");
    noteClientUpdateRequired();
    pressUpdate();
    await flush();
    expect(rn.Linking.openURL).toHaveBeenCalledExactlyOnceWith(ANDROID_APK_URL);
  });

  it("offers both destinations when an older Android build lacks the native module", async () => {
    rn.Platform.OS = "android";
    requireOptionalNativeModule.mockReturnValueOnce(null);
    noteClientUpdateRequired();
    pressUpdate();
    await flush();
    expect(rn.Linking.openURL).not.toHaveBeenCalled();
    const buttons = alertButtons();
    expect(buttons.map(({ text }) => text)).toEqual(["Google Play", "GitHub APK"]);
    buttons[1]?.onPress();
    await flush();
    expect(rn.Linking.openURL).toHaveBeenCalledExactlyOnceWith(ANDROID_APK_URL);
  });

  it("offers Google Play when Android cannot read the install source", async () => {
    rn.Platform.OS = "android";
    getInstallSource.mockRejectedValueOnce(new Error("Install source unavailable"));
    noteClientUpdateRequired();
    pressUpdate();
    await flush();
    expect(rn.Alert.alert).toHaveBeenCalledTimes(2);
    expect(rn.Linking.openURL).not.toHaveBeenCalled();
    pressUpdate();
    await flush();
    expect(rn.Linking.openURL).toHaveBeenCalledExactlyOnceWith(ANDROID_APP_STORE_URL);
  });

  it("opens the store when no over-the-air update can fix it, and asks again next time", async () => {
    noteClientUpdateRequired();
    pressUpdate();
    await flush();
    expect(updates.reloadAsync).not.toHaveBeenCalled();
    expect(rn.Linking.openURL).toHaveBeenCalledWith(IOS_APP_STORE_URL);
    noteClientUpdateRequired();
    expect(rn.Alert.alert).toHaveBeenCalledTimes(2);
  });

  it("opens the store instead of reloading on a rollback-only directive", async () => {
    updates.checkForUpdateAsync.mockResolvedValueOnce({
      isAvailable: false,
      isRollBackToEmbedded: true,
    });
    updates.fetchUpdateAsync.mockResolvedValueOnce({
      isNew: false,
      isRollBackToEmbedded: true,
    });
    await applyRequiredUpdate();
    expect(updates.reloadAsync).not.toHaveBeenCalled();
    expect(rn.Linking.openURL).toHaveBeenCalledExactlyOnceWith(IOS_APP_STORE_URL);
  });

  it("still opens the store on a slow foreground check without canceling staging or overlapping checks", async () => {
    vi.useFakeTimers();
    let now = 0;
    const stop = watchForegroundUpdates(() => now);
    const slow = deferred<{ isAvailable: boolean; isRollBackToEmbedded: boolean }>();
    try {
      updates.checkForUpdateAsync.mockReturnValueOnce(slow.promise);
      now = FOREGROUND_UPDATE_CHECK_MS;
      for (const listener of [...rn.listeners]) listener("background");
      for (const listener of [...rn.listeners]) listener("active");

      const required = applyRequiredUpdate(50);
      await vi.advanceTimersByTimeAsync(50);
      await required;

      expect(updates.fetchUpdateAsync).not.toHaveBeenCalled();
      expect(updates.reloadAsync).not.toHaveBeenCalled();
      expect(rn.Linking.openURL).toHaveBeenCalledExactlyOnceWith(IOS_APP_STORE_URL);

      // Another caller arriving while the native check is still in flight joins it instead of overlapping.
      const second = reloadAppForRecovery(50);
      await vi.advanceTimersByTimeAsync(50);
      expect(await second).toBe(true);
      expect(updates.checkForUpdateAsync).toHaveBeenCalledOnce();

      // A slow foreground response still stages the update for the next launch without reloading.
      await vi.advanceTimersByTimeAsync(10_000);
      slow.resolve({ isAvailable: true, isRollBackToEmbedded: false });
    } finally {
      stop();
      vi.useRealTimers();
      await flush();
    }
    expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();
  });
});

describe("foreground update checks", () => {
  it("downloads an update when the app returns from the background, at most every 15 minutes", async () => {
    let now = 0;
    const stop = watchForegroundUpdates(() => now);
    const emit = (state: string) => {
      for (const listener of [...rn.listeners]) listener(state);
    };
    updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true });
    now = FOREGROUND_UPDATE_CHECK_MS;
    emit("inactive");
    emit("active");
    expect(updates.checkForUpdateAsync).not.toHaveBeenCalled();
    emit("background");
    emit("active");
    await flush();
    expect(updates.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();
    // Downloaded for the next launch; nothing reloads under the user.
    expect(updates.reloadAsync).not.toHaveBeenCalled();
    now += FOREGROUND_UPDATE_CHECK_MS - 1;
    emit("background");
    emit("active");
    expect(updates.checkForUpdateAsync).toHaveBeenCalledOnce();
    stop();
    expect(rn.listeners).toHaveLength(0);
  });
});

describe("오래 떠났다가 돌아온 개인용 안드로이드 앱", () => {
  let now = 0;
  let stop = () => {};
  const busy = vi.fn(() => false);
  const emit = (state: string) => {
    for (const listener of [...rn.listeners]) listener(state);
  };
  const comeBack = async (away: number, during = () => {}) => {
    emit("background");
    now += away;
    during();
    emit("active");
    await vi.advanceTimersByTimeAsync(RETURN_SETTLE_MS);
  };

  const start = () => {
    stop = watchForegroundUpdates(() => now, busy);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("EXPO_PUBLIC_MOA", "1");
    rn.Platform.OS = "android";
    // 앱을 켤 때 expo-updates가 받아 두었고, 여기서는 받은 적이 없다.
    updates.latestContext.isUpdatePending = true;
    now = 0;
    start();
  });
  afterEach(() => {
    stop();
    busy.mockReset().mockReturnValue(false);
    updates.latestContext.isUpdatePending = false;
    vi.unstubAllEnvs();
    vi.useRealTimers();
    expect(opens.size).toBe(0);
  });

  it("받아 둔 새 버전으로 바꾸고, 잠깐 다녀온 때는 그대로 둔다", async () => {
    await comeBack(AWAY_RELOAD_MS - 1);
    expect(updates.reloadAsync).not.toHaveBeenCalled();
    await comeBack(AWAY_RELOAD_MS);
    expect(updates.reloadAsync).toHaveBeenCalledOnce();
  });

  it("받아 둔 것이 없거나 일반 앱이면 확인만 한다", async () => {
    updates.latestContext.isUpdatePending = false;
    await comeBack(AWAY_RELOAD_MS);
    updates.latestContext.isUpdatePending = true;
    stop();
    vi.stubEnv("EXPO_PUBLIC_MOA", "");
    start();
    await comeBack(AWAY_RELOAD_MS);
    expect(updates.checkForUpdateAsync).toHaveBeenCalledTimes(2);
    expect(updates.reloadAsync).not.toHaveBeenCalled();
  });

  it("돌아오자마자 다시 나가면 바꾸지 않는다", async () => {
    emit("background");
    now += AWAY_RELOAD_MS;
    emit("active");
    emit("background");
    await vi.advanceTimersByTimeAsync(RETURN_SETTLE_MS);
    expect(updates.reloadAsync).not.toHaveBeenCalled();
  });

  it("알림이나 링크로 돌아왔으면 누른 화면을 두고 다음에 바꾼다", async () => {
    await comeBack(AWAY_RELOAD_MS, () => opens.get("url")?.());
    await comeBack(AWAY_RELOAD_MS, () => opens.get("tap")?.());
    expect(updates.reloadAsync).not.toHaveBeenCalled();
    await comeBack(AWAY_RELOAD_MS);
    expect(updates.reloadAsync).toHaveBeenCalledOnce();
  });

  it("통화·녹음 중이거나 저장하지 않은 대화가 있으면 바꾸지 않는다", async () => {
    busy.mockReturnValue(true);
    await comeBack(AWAY_RELOAD_MS);
    busy.mockReturnValue(false);
    const release = holdReload();
    await comeBack(AWAY_RELOAD_MS);
    expect(updates.reloadAsync).not.toHaveBeenCalled();
    release();
    await comeBack(AWAY_RELOAD_MS);
    expect(updates.reloadAsync).toHaveBeenCalledOnce();
  });
});

describe("error boundary recovery", () => {
  it("applies a rollback-to-embedded directive automatically without looping when none exists", async () => {
    expect(await applyAvailableUpdate()).toBe(false);
    expect(updates.reloadAsync).not.toHaveBeenCalled();

    updates.checkForUpdateAsync.mockResolvedValueOnce({
      isAvailable: false,
      isRollBackToEmbedded: true,
    });
    updates.fetchUpdateAsync.mockResolvedValueOnce({
      isNew: false,
      isRollBackToEmbedded: true,
    });

    expect(await applyAvailableUpdate()).toBe(true);
    expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(updates.reloadAsync).toHaveBeenCalledOnce();
  });

  it("skips auto-reload when the caller is no longer showing the error screen", async () => {
    updates.checkForUpdateAsync.mockResolvedValueOnce({ isAvailable: true });
    expect(await applyAvailableUpdate(() => false)).toBe(false);
    expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(updates.reloadAsync).not.toHaveBeenCalled();
  });

  it("shares an in-flight update check and reloads once when recovery is triggered manually", async () => {
    const check = deferred<{ isAvailable: boolean; isRollBackToEmbedded: boolean }>();
    updates.checkForUpdateAsync.mockReturnValueOnce(check.promise);

    const auto = applyAvailableUpdate();
    const manual = reloadAppForRecovery();
    check.resolve({ isAvailable: true, isRollBackToEmbedded: false });

    expect(await Promise.all([auto, manual])).toEqual([true, true]);
    expect(updates.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(updates.reloadAsync).toHaveBeenCalledOnce();
  });

  it("reloads even when the update check fails or times out, and reports false when reload is unavailable", async () => {
    updates.checkForUpdateAsync.mockRejectedValueOnce(new Error("offline"));
    expect(await reloadAppForRecovery()).toBe(true);
    expect(updates.reloadAsync).toHaveBeenCalledOnce();

    vi.useFakeTimers();
    const slowCheck = deferred<{ isAvailable: boolean; isRollBackToEmbedded: boolean }>();
    try {
      updates.checkForUpdateAsync.mockReturnValueOnce(slowCheck.promise);
      const pending = reloadAppForRecovery(50);
      await vi.advanceTimersByTimeAsync(50);
      expect(await pending).toBe(true);
      expect(updates.reloadAsync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      slowCheck.resolve({ isAvailable: false, isRollBackToEmbedded: false });
      await flush();
    }

    updates.reloadAsync.mockRejectedValueOnce(new Error("reload failed"));
    expect(await reloadAppForRecovery()).toBe(false);

    updates.isEnabled = false;
    expect(canReloadForRecovery()).toBe(false);
    expect(await reloadAppForRecovery()).toBe(false);
  });
});
