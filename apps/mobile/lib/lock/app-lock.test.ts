import { deferred } from "@rakazo/core/test-async";
import type * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** 네이티브 가림막과 폰의 시계. `clock`은 사용자가 바꿀 수 없는 시각이다. */
const phone = vi.hoisted(() => ({
  os: "android",
  supported: true,
  covered: false,
  /** 읽음 처리와 알림이 보는 값. */
  locked: false,
  hidesRecents: false,
  leftAt: null as number | null,
  /** 가리기를 켜라는 말이 폰에 닿기 전에 앱을 떠났는지. */
  left: false,
  clock: 0,
  returned: () => {},
  widgetShown: false,
  /** 알림에 내용을 보이는지. 앱을 새로 켜도 남는다. */
  showsContent: true,
  /** 예전 설치 파일에는 없다. */
  hidesContent: true,
}));
const auth = vi.hoisted(() => ({ authenticateAsync: vi.fn(), cancelAuthenticate: vi.fn() }));
vi.mock("expo-local-authentication", () => auth);
vi.mock("expo-modules-core", () => ({
  Platform: {
    get OS() {
      return phone.os;
    },
  },
  requireOptionalNativeModule: () => ({
    supported: phone.supported,
    setEnabled: async (enabled: boolean) => {
      Object.assign(phone, { hidesRecents: enabled, leftAt: null });
      if (enabled && phone.left) Object.assign(phone, { covered: true, leftAt: phone.clock });
    },
    cover: async () => {
      phone.covered = true;
    },
    uncover: () => {
      Object.assign(phone, { covered: false, leftAt: null });
    },
    awayMs: () => (phone.leftAt === null ? null : phone.clock - phone.leftAt),
    // 홈 화면 위젯.
    clear: async () => {
      phone.widgetShown = false;
    },
    // 알림.
    ...(phone.hidesContent && {
      showsContent: () => phone.showsContent,
      setShowsContent: async (shown: boolean) => {
        phone.showsContent = shown;
      },
    }),
  }),
}));
vi.mock("../platform/app-foreground", () => ({
  subscribeAppState: (listener: (state: string) => void) => {
    phone.returned = () => listener("active");
  },
  setAppLocked: (locked: boolean) => {
    phone.locked = locked;
  },
}));
vi.mock("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "default",
  clearLastNotificationResponse: vi.fn(),
}));
vi.mock("expo-router/react-navigation", () => ({ CommonActions: { reset: vi.fn() } }));
vi.mock("../api/session", () => ({
  currentSessionGeneration: () => 1,
  snapshotSessionToken: async () => ({ ok: true, value: "token" }),
}));

const KEY = "rakazo.app-lock";
const fail = (error: string) => ({ success: false, error }) as const;

/** 앱을 새로 켠 것처럼 모듈을 다시 불러온다. 네이티브 가림막도 처음 상태가 된다. */
async function coldStart(saved?: string) {
  Object.assign(phone, { covered: false, hidesRecents: false, leftAt: null });
  if (saved) await SecureStore.setItemAsync(KEY, saved);
  vi.resetModules();
  const app = await import("./app-lock");
  await app.loadAppLock();
  return { ...app, store: vi.mocked(await import("expo-secure-store")) };
}

function leaveFor(ms: number) {
  if (phone.hidesRecents) Object.assign(phone, { covered: true, leftAt: phone.clock });
  phone.clock += ms;
  phone.returned();
}

beforeEach(() => {
  Object.assign(phone, { os: "android", supported: true, showsContent: true, hidesContent: true });
  auth.authenticateAsync.mockReset().mockResolvedValue({ success: true });
  auth.cancelAuthenticate.mockReset();
});

describe("앱 잠금", () => {
  it("저장된 값이 없으면 꺼져 있고 돌아와도 그대로 보인다", async () => {
    const app = await coldStart();
    leaveFor(60 * 60_000);
    expect(app.getAppLock()).toEqual({ state: "off" });
    expect(phone).toMatchObject({ covered: false, hidesRecents: false });
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
  });

  it("화면을 가릴 수 없는 폰에서는 저장된 값이 있어도 꺼져 있다", async () => {
    phone.supported = false;
    const app = await coldStart("now");
    expect(app.appLockSupported).toBe(false);
    expect(app.getAppLock()).toEqual({ state: "off" });
  });

  it("인증해야 켜지고, 앱을 새로 켜면 화면을 가린 채 잠겨 있다", async () => {
    const first = await coldStart();
    await expect(first.setAppLock("15m")).resolves.toBe("ok");
    expect(phone).toMatchObject({ covered: false, hidesRecents: true });

    const next = await coldStart();
    expect(next.getAppLock()).toEqual({ state: "locked", delay: "15m" });
    expect(phone).toMatchObject({ covered: true, locked: true });
    await next.unlockApp();
    expect(next.getAppLock()).toEqual({ state: "open", delay: "15m" });
    expect(phone).toMatchObject({ covered: false, locked: false });

    leaveFor(15 * 60_000);
    expect(phone).toMatchObject({ covered: true, locked: true });
    await next.unlockApp();
    await next.setAppLock("off");
    expect(phone).toMatchObject({ covered: false, hidesRecents: false });
    expect((await coldStart()).getAppLock()).toEqual({ state: "off" });
  });

  it("끄거나 시간을 바꿀 때도 인증해야 하고, 못 하면 그대로 잠긴다", async () => {
    const app = await coldStart("now");
    await app.unlockApp();
    for (const choice of ["off", "15m"] as const) {
      auth.authenticateAsync.mockResolvedValueOnce(fail("user_cancel"));
      await expect(app.setAppLock(choice)).resolves.toBe("cancelled");
      expect(app.getAppLock()).toEqual({ state: "open", delay: "now" });
      expect(await app.store.getItemAsync(KEY)).toBe("now");
    }
    leaveFor(0);
    expect(app.getAppLock().state).toBe("locked");
    // 잠긴 채로는 묻지도 바꾸지도 않는다.
    auth.authenticateAsync.mockClear();
    await expect(app.setAppLock("off")).resolves.toBe("cancelled");
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
    expect(phone).toMatchObject({ covered: true, locked: true, hidesRecents: true });
  });

  it("화면 잠금을 없앤 폰에서는 확인할 수 없어 끄기만 된다", async () => {
    const app = await coldStart("now");
    await app.unlockApp();
    auth.authenticateAsync.mockResolvedValue(fail("not_enrolled"));
    await expect(app.setAppLock("15m")).resolves.toBe("noScreenLock");
    expect(app.getAppLock()).toEqual({ state: "open", delay: "now" });
    await expect(app.setAppLock("off")).resolves.toBe("ok");
    expect(app.getAppLock()).toEqual({ state: "off" });
  });

  it("비밀번호 화면으로 나갔다 와도 맞게 넣으면 꺼진다", async () => {
    const app = await coldStart("now");
    await app.unlockApp();
    const typed = deferred<unknown>();
    auth.authenticateAsync.mockReturnValueOnce(typed.promise);
    const turningOff = app.setAppLock("off");
    await vi.waitFor(() => expect(auth.authenticateAsync).toHaveBeenCalledTimes(2));
    leaveFor(1_000);
    typed.resolve({ success: true });
    await expect(turningOff).resolves.toBe("ok");
    expect(app.getAppLock()).toEqual({ state: "off" });
    expect(phone).toMatchObject({ covered: false, hidesRecents: false });
  });

  it("로그아웃해 꺼진 채 다시 불러오면 최근 앱 가리기도 푼다", async () => {
    const app = await coldStart("now");
    await app.forgetAppLock();
    vi.resetModules();
    await (await import("./app-lock")).loadAppLock();
    expect(phone.hidesRecents).toBe(false);
  });

  it("켤 때 홈 화면 위젯의 일정 제목부터 지우고 저장한다", async () => {
    const app = await coldStart();
    phone.widgetShown = true;
    app.store.setItemAsync.mockImplementationOnce(async () => {
      expect(phone.widgetShown).toBe(false);
    });
    await expect(app.setAppLock("now")).resolves.toBe("ok");
    expect(app.store.setItemAsync).toHaveBeenCalledOnce();
  });

  it.each([
    ["새로 켜는", undefined, "now", 0],
    ["시간을 바꾸는", "15m", "1m", 60_000],
  ] as const)("%s 사이에 앱을 떠났다 오면 잠근다", async (_, saved, choice, away) => {
    for (const whileSaving of [true, false]) {
      const app = await coldStart();
      if (saved) await app.setAppLock(saved);
      const back = () => {
        phone.clock += 15 * 60_000;
        phone.returned();
      };
      app.store.setItemAsync.mockImplementationOnce(async () => {
        expect(phone.hidesRecents).toBe(true);
        Object.assign(phone, { covered: true, leftAt: phone.clock });
        if (whileSaving) back();
      });
      await expect(app.setAppLock(choice)).resolves.toBe("ok");
      // 저장이 앱으로 돌아오는 도중에 끝나면, 돌아왔다는 것을 그 뒤에 안다.
      expect(phone).toMatchObject({ covered: true, locked: whileSaving });
      if (!whileSaving) back();
      expect(app.getAppLock()).toEqual({ state: "locked", delay: choice });
      expect(phone.covered).toBe(true);
      await app.unlockApp();
      leaveFor(away);
      expect(app.getAppLock().state).toBe("locked");
      await app.store.deleteItemAsync(KEY);
    }
  });

  it("가리기를 켜기도 전에 앱을 떠났다 와도 잠근다", async () => {
    const app = await coldStart();
    phone.left = true;
    await expect(app.setAppLock("now")).resolves.toBe("ok");
    phone.left = false;
    expect(phone.covered).toBe(true);
    phone.returned();
    expect(app.getAppLock()).toEqual({ state: "locked", delay: "now" });
  });

  it("화면 잠금이 없거나 저장하지 못하면 켜지지 않는다", async () => {
    const app = await coldStart();
    auth.authenticateAsync.mockResolvedValueOnce(fail("not_enrolled"));
    await expect(app.setAppLock("now")).resolves.toBe("noScreenLock");
    app.store.setItemAsync.mockRejectedValueOnce(new Error("keystore"));
    await expect(app.setAppLock("now")).rejects.toThrow("keystore");
    expect(app.getAppLock()).toEqual({ state: "off" });
    expect(phone.hidesRecents).toBe(false);
    await app.setAppLock("now");
    app.store.setItemAsync.mockImplementationOnce(async () => {
      leaveFor(1_000);
      throw new Error("keystore");
    });
    await expect(app.setAppLock("15m")).rejects.toThrow("keystore");
    expect(app.getAppLock()).toEqual({ state: "locked", delay: "now" });
  });

  it("폰 시계를 뒤로 돌려도 지난 시간대로, 정한 시간이 지나야 가린 채 잠긴다", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T12:00:00Z") });
    try {
      const app = await coldStart();
      await app.setAppLock("1m");
      leaveFor(59_000);
      leaveFor(59_000);
      expect(app.getAppLock().state).toBe("open");
      expect(phone.covered).toBe(false);
      vi.setSystemTime(new Date("2026-12-22T11:00:00Z"));
      leaveFor(60_000);
      expect(app.getAppLock().state).toBe("locked");
      expect(phone.covered).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("취소하거나 실패하면 가린 채로 이유만 남기고, 다시 열 수 있다", async () => {
    const app = await coldStart("now");
    for (const [error, problem] of [
      ["user_cancel", undefined],
      ["lockout", "failed"],
      ["not_enrolled", "noScreenLock"],
    ] as const) {
      auth.authenticateAsync.mockResolvedValueOnce(fail(error));
      await app.unlockApp();
      expect(app.getAppLock()).toEqual({ state: "locked", delay: "now", problem });
      expect(phone.covered).toBe(true);
    }
    await app.unlockApp();
    expect(app.getAppLock().state).toBe("open");
  });

  it("답이 오지 않는 인증은 버리고 새로 묻는다", async () => {
    const app = await coldStart("now");
    const unanswered = deferred<unknown>();
    auth.authenticateAsync.mockReturnValueOnce(unanswered.promise);
    const first = app.unlockApp();
    await vi.waitFor(() => expect(auth.authenticateAsync).toHaveBeenCalledTimes(1));
    auth.cancelAuthenticate.mockImplementationOnce(() => unanswered.resolve(fail("user_cancel")));
    await Promise.all([first, app.unlockApp()]);
    expect(app.getAppLock().state).toBe("open");
  });

  it("아이폰에는 남은 인증을 거두는 기능이 없어도 열리고, 비밀번호가 없으면 그렇게 알린다", async () => {
    phone.os = "ios";
    auth.cancelAuthenticate.mockRejectedValue(new Error("not available on ios"));
    const app = await coldStart("now");
    auth.authenticateAsync.mockResolvedValueOnce(fail("passcode_not_set"));
    await app.unlockApp();
    expect(app.getAppLock()).toEqual({ state: "locked", delay: "now", problem: "noScreenLock" });
    await app.unlockApp();
    expect(app.getAppLock().state).toBe("open");
    // 주지 않으면 폰의 말과 상관없이 영어로 뜬다.
    expect(auth.authenticateAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({ cancelLabel: "Cancel" }),
    );
  });

  it("비밀번호 화면으로 나갔다 오는 데 오래 걸려도 맞게 넣으면 열린다", async () => {
    const app = await coldStart("now");
    const typed = deferred<unknown>();
    auth.authenticateAsync.mockReturnValueOnce(typed.promise);
    const unlocking = app.unlockApp();
    await vi.waitFor(() => expect(auth.authenticateAsync).toHaveBeenCalledOnce());
    leaveFor(60_000);
    typed.resolve({ success: true });
    await unlocking;
    expect(app.getAppLock().state).toBe("open");
  });

  it("저장된 값을 읽지 못하거나 모르는 값이면 잠근다", async () => {
    vi.resetModules();
    const store = vi.mocked(await import("expo-secure-store"));
    store.getItemAsync.mockRejectedValueOnce(new Error("keystore"));
    const { getAppLock, loadAppLock } = await import("./app-lock");
    await loadAppLock();
    expect(getAppLock().state).toBe("locked");
    expect((await coldStart("1h")).getAppLock().state).toBe("locked");
  });

  it("알림을 눌러 들어오면 대화는 아래에서 열리지만 잠금은 그대로다", async () => {
    const app = await coldStart("15m");
    const { openNotificationResponse } = await import("../notifications/open-notification");
    const { router } = await import("expo-router");
    const data = { botId: "bot", threadId: "thread" };
    const tap = {
      actionIdentifier: "default",
      notification: { request: { identifier: "tap", content: { data } } },
    } as unknown as Notifications.NotificationResponse;
    const navigation = { getRootState: () => undefined, dispatch: vi.fn() };
    await expect(openNotificationResponse(tap, navigation as never)).resolves.toBe(true);
    expect(router.push).toHaveBeenCalledOnce();
    expect(app.getAppLock().state).toBe("locked");
    expect(phone.covered).toBe(true);
  });
});

describe("알림에 내용 보이기", () => {
  it("잠금이 켜져 있을 때만 정할 수 있고, 처음에는 보인다", async () => {
    const app = await coldStart();
    expect(app.notificationContentShown()).toBeNull();
    await app.setAppLock("now");
    expect(app.notificationContentShown()).toBe(true);
    phone.hidesContent = false;
    expect((await coldStart("now")).notificationContentShown()).toBeNull();
  });

  it("가리는 것은 바로 되고, 다시 보이려면 인증해야 한다", async () => {
    const app = await coldStart("now");
    await app.unlockApp();
    auth.authenticateAsync.mockClear();
    await expect(app.setNotificationContentShown(false)).resolves.toBe("ok");
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
    expect(app.notificationContentShown()).toBe(false);

    for (const [error, result] of [
      ["user_cancel", "cancelled"],
      ["not_enrolled", "noScreenLock"],
    ] as const) {
      auth.authenticateAsync.mockResolvedValueOnce(fail(error));
      await expect(app.setNotificationContentShown(true)).resolves.toBe(result);
      expect(phone.showsContent).toBe(false);
    }
    await expect(app.setNotificationContentShown(true)).resolves.toBe("ok");
    expect(phone.showsContent).toBe(true);
  });

  it("잠긴 채로는 묻지도 바꾸지도 않는다", async () => {
    const app = await coldStart("now");
    await expect(app.setNotificationContentShown(false)).resolves.toBe("cancelled");
    phone.showsContent = false;
    await expect(app.setNotificationContentShown(true)).resolves.toBe("cancelled");
    expect(phone.showsContent).toBe(false);
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
  });

  it("앱을 새로 켜거나 잠금 시간을 바꿔도 가린 채이고, 잠금을 끄면 다시 보인다", async () => {
    phone.showsContent = false;
    const app = await coldStart("now");
    await app.unlockApp();
    await app.setAppLock("15m");
    expect(phone.showsContent).toBe(false);
    auth.authenticateAsync.mockResolvedValueOnce(fail("user_cancel"));
    await app.setAppLock("off");
    expect(phone.showsContent).toBe(false);
    await app.setAppLock("off");
    expect(phone.showsContent).toBe(true);
  });

  it("잠긴 화면에서 로그아웃해 잠금이 지워지면 다시 불러올 때 보인다", async () => {
    phone.showsContent = false;
    const app = await coldStart("now");
    await app.forgetAppLock();
    await coldStart();
    expect(phone.showsContent).toBe(true);
  });

  it("잠금이 켜졌는지 읽지 못하면 가린 채로 둔다", async () => {
    phone.showsContent = false;
    vi.resetModules();
    const store = vi.mocked(await import("expo-secure-store"));
    store.getItemAsync.mockRejectedValueOnce(new Error("keystore"));
    await (await import("./app-lock")).loadAppLock();
    expect(phone.showsContent).toBe(false);
  });
});
