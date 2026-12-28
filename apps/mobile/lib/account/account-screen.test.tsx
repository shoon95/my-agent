// @vitest-environment jsdom

import "../bots/avatar-animation.test-support";
import "../composer/composer-disk.test-support";
import type { AccountSecurity, QuietHours } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { avatarSetRequest } from "@rakazo/i18n/avatar-set-request";
import { tokensForAppearance } from "@rakazo/ui-tokens";
import { notifyManager } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import type { ReactNode } from "react";
import { act, createElement, useEffect } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Account from "../../app/(settings)/account";
import General from "../../app/(settings)/general";
import Labs from "../../app/(settings)/labs";
import NotificationSettings from "../../app/(settings)/notifications";
import Profile from "../../app/(settings)/profile";
import type * as Api from "../api/api";
import { rpc, setSelectedSpace } from "../api/api";
import type * as ApiServer from "../api/api-server";
import { recordSavedServer, removeSavedServer } from "../api/saved-servers";
import { loadParkedAccounts } from "../api/server-sessions";
import type * as Session from "../api/session";
import { currentSessionGeneration } from "../api/session";
import type * as ApiAuth from "../auth/api-auth";
import {
  deleteAccount,
  fetchAccountSecurity,
  requestAccountDeletionCode,
  signOut,
} from "../auth/api-auth";
import { replaceWithSignIn } from "../auth/auth-routing";
import { endCallBeforeSessionEnd } from "../calls/call-session";
import { failing, files } from "../composer/composer-disk.test-support";
import {
  composerDraftScope,
  readComposerDraft,
  writeComposerDraft,
} from "../composer/composer-draft";
import { setResponseStreamingPreference } from "../preferences/response-streaming";
import { accountRpcQuery, queryClient, rpcQuery } from "../query/query";
import { registerSettingsSheet } from "../settings/settings-sheet";
import type * as ThreadFeedback from "../thread/send/thread-feedback";
import { hasUnsentSends } from "../thread/send/thread-feedback";
import { promptAccountDeletion } from "./delete-account-prompt";

type Pressed = {
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  disabled?: boolean;
  onPress?: () => void;
};
const { element, account } = vi.hoisted(() => ({
  element:
    (tag: string) =>
    ({ children, accessibilityLabel, accessibilityRole, disabled, onPress }: Pressed) =>
      createElement(
        tag,
        { "aria-label": accessibilityLabel, role: accessibilityRole, disabled, onClick: onPress },
        children,
      ),
  account: {
    me: { userId: "user-1", name: "Tester", email: "tester@example.test" } as Record<
      string,
      unknown
    >,
    copy: vi.fn(async () => true),
    push: vi.fn(),
    dismissTo: vi.fn(),
    focused: true,
    saveApiBase: vi.fn(),
    switchAccount: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as const),
    approvals: { mode: "ask", enabled: false, skipApprovals: false, checkerAvailable: true },
    rules: [] as { id: string }[],
    messaging: { enabled: true },
    plans: [] as unknown[],
    billing: {} as Record<string, unknown>,
    usage: {} as Record<string, unknown>,
  },
}));

vi.mock("../devices/app-usage", () => ({ appUsageSupported: false }));
vi.mock("../layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../thread/send/unsent-sends", () => ({ unsentSendsRestored: vi.fn(async () => true) }));
// The unsent-message warning reads this without a screen subscription; tests flip it per case.
vi.mock("../thread/send/thread-feedback", async (importOriginal) => ({
  ...(await importOriginal<typeof ThreadFeedback>()),
  hasUnsentSends: vi.fn(() => false),
}));
vi.mock("../../components/composer/composer-keyboard", () => ({
  supportsComposerHardwareEnter: false,
}));
vi.mock("../../components/ui/window-keyboard-avoiding-view", () => ({
  WindowKeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: account.copy }));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("expo-notifications", () => ({
  getPermissionsAsync: vi.fn(async () => ({ status: "granted" })),
}));
// The real sign-out flow runs in one test; its store and caches need these.
vi.mock("../api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: vi.fn() },
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
  KeyboardAvoidingView: element("div"),
  Modal: ({ children, visible = true }: { children?: ReactNode; visible?: boolean }) =>
    visible ? createElement("section", null, children) : null,
  Platform: { OS: "ios", Version: 27 },
  Pressable: element("button"),
  ScrollView: element("div"),
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  Text: element("span"),
  TextInput: ({
    accessibilityLabel,
    editable,
    onChangeText,
    secureTextEntry,
    value,
  }: {
    accessibilityLabel?: string;
    editable?: boolean;
    onChangeText?: (value: string) => void;
    secureTextEntry?: boolean;
    value?: string;
  }) =>
    createElement("input", {
      "aria-label": accessibilityLabel,
      disabled: editable === false,
      onChange: (event: { target: { value: string } }) => onChangeText?.(event.target.value),
      type: secureTextEntry ? "password" : "text",
      value,
    }),
  View: element("div"),
}));
type MenuAction = {
  id: string;
  title: string;
  state?: string;
  attributes?: { disabled?: boolean };
  subactions?: MenuAction[];
};
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({
    title,
    children,
    actions,
    onPressAction,
  }: {
    title?: string;
    children?: ReactNode;
    actions: MenuAction[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    createElement(
      "div",
      { "aria-label": title },
      children,
      actions
        .flatMap((action) => action.subactions ?? [action])
        .map((action) =>
          createElement(
            "button",
            {
              key: action.id,
              type: "button",
              "data-menu-action": action.id,
              "data-state": action.state,
              disabled: action.attributes?.disabled,
              onClick: () => onPressAction({ nativeEvent: { event: action.id } }),
            },
            action.title,
          ),
        ),
    ),
}));
vi.mock("expo-router", () => {
  const router = {
    push: account.push,
    dismissTo: account.dismissTo,
    back: () => undefined,
  };
  return {
    useFocusEffect: (effect: () => undefined | (() => void)) => useEffect(effect, [effect]),
    useIsFocused: () => account.focused,
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ isFocused: () => account.focused }),
    useRouter: () => router,
  };
});
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: element("div"),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../api/roster-signals", () => ({ useLiveStream: vi.fn() }));
vi.mock("../../components/ui/app-mark", () => ({ AppMark: () => null }));
vi.mock("../../components/native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => createElement("button", { type: "button", disabled, onClick: onPress }, label),
}));
vi.mock("../../components/native/native-segmented-control", () => ({
  NativeSegmentedControl: ({
    accessibilityLabel,
    value,
    options,
    disabled = false,
    onChange,
  }: {
    accessibilityLabel: string;
    value: string;
    options: { value: string; label: string }[];
    disabled?: boolean;
    onChange: (value: string) => void;
  }) =>
    createElement(
      "div",
      { "aria-label": accessibilityLabel, "data-disabled": String(disabled) },
      options.map((option) =>
        createElement(
          "button",
          {
            type: "button",
            key: option.value,
            "aria-pressed": value === option.value,
            onClick: () => onChange(option.value),
          },
          option.label,
        ),
      ),
    ),
}));
vi.mock("../../components/settings/settings-group", () => ({
  SettingsGroup: ({ accessibilityLabel, children, footer }: Pressed & { footer?: string }) =>
    createElement("div", { "aria-label": accessibilityLabel }, children, footer),
  SettingsInputRow: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel?: string;
    value?: string;
    onChangeText?: (text: string) => void;
  }) =>
    createElement("input", {
      "aria-label": accessibilityLabel,
      value,
      onChange: (event: { target: { value: string } }) => onChangeText?.(event.target.value),
    }),
  SettingsLabel: element("span"),
  SettingsRow: ({
    title,
    value,
    accessibilityRole,
    chevron,
    disabled,
    onPress,
  }: {
    title: string;
    value?: string;
    accessibilityRole?: string;
    chevron?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        role: accessibilityRole,
        "data-chevron": chevron,
        "data-value": value,
        "data-row": "",
        disabled,
        onClick: onPress,
      },
      title,
    ),
  SettingsSwitch: ({
    label,
    value,
    disabled,
    onChange,
  }: {
    label: string;
    value: boolean;
    disabled?: boolean;
    onChange: (value: boolean) => void;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        role: "switch",
        "aria-label": label,
        "aria-checked": value,
        disabled,
        onClick: () => onChange(!value),
      },
      label,
    ),
  useStackedSettings: () => false,
}));
vi.mock("../api/api-server", async (importOriginal) => {
  const original = await importOriginal<typeof ApiServer>();
  return {
    ...original,
    saveApiBase: (...args: Parameters<typeof ApiServer.saveApiBase>) =>
      account.saveApiBase(...args),
    switchAccount: (...args: Parameters<typeof ApiServer.switchAccount>) =>
      account.switchAccount(...args),
  };
});
vi.mock("../api/api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  currentApiBase: () => "http://127.0.0.1:3100",
  rpc: vi.fn(async (method: string) =>
    method === "botAvatars/generation"
      ? { available: true }
      : method === "me"
        ? account.me
        : method === "autoReview/get"
          ? account.approvals
          : method === "approvalRules/list"
            ? account.rules
            : method === "messaging/status"
              ? account.messaging
              : method === "usage/limits"
                ? account.plans
                : method === "billing/status"
                  ? account.billing
                  : method === "usage/summary"
                    ? account.usage
                    : {},
  ),
  captureApiRequestContext: async (spaceId: string | null = "space-1") => ({
    apiBase: "http://127.0.0.1:3100",
    sessionGeneration: currentSessionGeneration(),
    headers: spaceId ? { "x-rakazo-space-id": spaceId } : {},
  }),
}));
vi.mock("../platform/app-foreground", () => ({ useAppForeground: () => true }));
const personal = vi.hoisted(() => ({ request: vi.fn(), server: vi.fn(() => false) }));
vi.mock("../meetings/personal-api", () => ({ requestPersonal: personal.request }));
vi.mock("../settings/personal-server", () => ({ personalServer: personal.server }));
vi.mock("../auth/api-auth", () => ({
  deleteAccount: vi.fn(),
  fetchAccountSecurity: vi.fn(async () => ({ hasPassword: true })),
  passwordResetCapabilities: vi.fn(async () => ({})),
  requestAccountDeletionCode: vi.fn(),
  signOut: vi.fn(),
  updateAccountName: vi.fn(),
}));
vi.mock("../api/session", async (importOriginal) => ({
  ...(await importOriginal<typeof Session>()),
  loadSessionToken: vi.fn(async () => "token"),
}));
vi.mock("../platform/app-version", () => ({
  formatUpdateLabel: () => "",
  getAppVersionInfo: () => ({ version: "1.0.0", build: "1" }),
}));
const storeReview = vi.hoisted(() => ({ url: null as string | null, open: vi.fn() }));
vi.mock("../platform/store-review", () => ({
  openWriteReview: storeReview.open,
  writeReviewUrl: () => storeReview.url,
}));
const storeUpdate = vi.hoisted(() => ({ available: false, open: vi.fn() }));
const phoneInstall = vi.hoisted(() => ({
  latest: null as { url: string; runtime: string } | null,
  open: vi.fn(),
}));
vi.mock("../platform/phone-install", () => ({
  openPhoneInstall: phoneInstall.open,
  usePhoneInstall: () => phoneInstall.latest,
}));
vi.mock("../platform/store-update", () => ({
  openStoreListing: storeUpdate.open,
  useStoreUpdateAvailable: () => storeUpdate.available,
}));
vi.mock("../appearance/app-icon", () => ({
  appIconRead: { queryKey: ["device", "app-icon"], queryFn: async () => ({ supported: false }) },
}));
vi.mock("../appearance/appearance", () => ({
  getCachedAppearancePreference: () => "system",
  mobileTokens: () => ({}),
  resolveMobileAppearance: () => "light",
  setAppearancePreference: vi.fn(),
}));
vi.mock("../inbox/archived/archived-chats", () => ({
  archivedChatCounts: () => ({ bots: 0, groups: 0 }),
  loadArchivedChats: vi.fn(async () => ({ bots: [], groups: [] })),
}));
vi.mock("../auth/auth-routing", () => ({ replaceWithSignIn: vi.fn() }));
vi.mock("../calls/call-session", () => ({ endCallBeforeSessionEnd: vi.fn(async () => undefined) }));
vi.mock("./delete-account-prompt", () => ({ promptAccountDeletion: vi.fn() }));
const haptics = vi.hoisted(() => ({
  enabled: true,
  listeners: new Set<() => void>(),
  load: vi.fn(async () => undefined),
  save: vi.fn(async (_value: boolean) => undefined),
}));
vi.mock("../native/haptics", () => ({
  getHapticsEnabled: () => haptics.enabled,
  loadHapticsPreference: haptics.load,
  setHapticsEnabled: (value: boolean) => {
    haptics.enabled = value;
    for (const listener of haptics.listeners) listener();
    return haptics.save(value);
  },
  subscribeHaptics: (listener: () => void) => {
    haptics.listeners.add(listener);
    return () => haptics.listeners.delete(listener);
  },
}));
vi.mock("../notifications/live-notifications", () => ({
  canPostPromotedNotifications: vi.fn(async () => false),
  DEFAULT_LIVE_NOTIFICATION_SETTINGS: {},
  getLiveNotificationSettings: vi.fn(async () => ({})),
  hasLiveUpdateSettings: () => false,
  openLiveNotificationSettings: vi.fn(),
  openPromotedNotificationSettings: vi.fn(),
  resumeLiveNotifications: vi.fn(async () => undefined),
  setLiveNotificationSettings: vi.fn(),
  stopLiveNotifications: vi.fn(async () => undefined),
}));
const { styles } = vi.hoisted(() => ({ styles: new Proxy({}, { get: () => ({}) }) }));
vi.mock("../native/native", () => ({
  native: new Proxy({}, { get: () => "#000" }),
  useMobileTokens: () => tokensForAppearance("light"),
  useResolvedAppearance: () => "light",
  useThemedStyles: () => styles,
}));
vi.mock("../auth/passkey", () => ({
  addPasskey: vi.fn(),
  deletePasskey: vi.fn(),
  listPasskeys: vi.fn(async () => []),
  passkeysAvailable: vi.fn(async () => false),
  renamePasskey: vi.fn(),
}));
vi.mock("../spaces/organizations", () => ({
  activeOrganization: () => undefined,
  organizationSwitchEpoch: () => 0,
  useOrganizations: () => ({ data: undefined }),
}));
vi.mock("../notifications/push", () => ({ registerPushToken: vi.fn() }));
vi.mock("../auth/returning-user", () => ({ forgetSignedIn: vi.fn() }));
vi.mock("../query/queued-save", () => ({ createQueuedSave: () => ({ save: vi.fn() }) }));
vi.mock("../preferences/remote-images-preference", () => ({
  getCachedRemoteImagesEnabled: () => true,
  setRemoteImagesPreference: vi.fn(),
  subscribeRemoteImages: () => () => undefined,
}));
vi.mock("../preferences/response-streaming", () => ({
  getCachedResponseStreamingEnabled: () => true,
  setResponseStreamingPreference: vi.fn(),
  subscribeResponseStreaming: () => () => undefined,
}));
vi.mock("../inbox/sections/section-name-prompt", () => ({ promptSectionName: vi.fn() }));
vi.mock("../auth/sso", () => ({ continueWithSso: vi.fn() }));
const trusted = vi.hoisted(() => ({
  sites: [] as string[],
  remove: vi.fn(async (_site: string) => undefined),
}));
vi.mock("../settings/trusted-link-sites", () => ({
  loadTrustedLinkSites: vi.fn(async () => undefined),
  removeTrustedLinkSite: trusted.remove,
  useTrustedLinkSites: () => trusted.sites,
}));

function security(overrides: Partial<AccountSecurity> = {}): AccountSecurity {
  return {
    hasPassword: true,
    freshOidcAuth: false,
    ssoLinked: false,
    emailDeletion: false,
    sso: null,
    ...overrides,
  };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

// Cache updates reach the screen inside act instead of on a later timer.
notifyManager.setScheduler((callback) => callback());

beforeEach(() => {
  setSelectedSpace("space-1");
  vi.clearAllMocks();
  queryClient.clear();
  account.me = {
    userId: "user-1",
    name: "Tester",
    email: "tester@example.test",
    labs: [],
    labsAvailable: ["board"],
  };
  account.rules = [];
  account.messaging = { enabled: true };
  account.plans = [];
  account.billing = {};
  account.usage = {};
  haptics.enabled = true;
  storeUpdate.available = false;
  phoneInstall.latest = null;
  storeReview.url = null;
  haptics.listeners.clear();
  haptics.save.mockReset().mockResolvedValue(undefined);
  haptics.load.mockReset().mockResolvedValue(undefined);
  vi.mocked(fetchAccountSecurity).mockResolvedValue(security());
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("copies a standalone admin command only after the operator chooses Copy", async () => {
  account.me.serverAdminSetup = {
    role: "unconfigured",
    standalone: true,
    needsVerification: false,
  };
  const { press } = await renderAccount(General);
  await press("No server admin configured");
  expect(account.copy).not.toHaveBeenCalled();
  const buttons = vi.mocked(Alert.alert).mock.lastCall?.[2];
  await act(async () => buttons?.find((button) => button.text === "Copy command")?.onPress?.());
  expect(account.copy).toHaveBeenCalledWith(
    "sh /run/rakazo-secrets/start node dist/cli/admin.js server-admin grant 'tester@example.test'",
  );
});

it("keeps bot style visible when the account has no saved style", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<General />));

  expect(container.querySelector('[aria-label="Appearance"]')).not.toBeNull();
  expect(container.textContent).toContain("Language");
  expect(container.querySelector('[aria-label="Bot style"]')).not.toBeNull();
  expect(container.textContent).not.toContain("Avatars");
  expect(container.textContent).not.toContain("Robot");
  expect(container.textContent).not.toContain("Organic");
});

it("먼저 말 걸기는 서버가 아는 단계와 하루 횟수를 보이고, 고르면 바로 바꾼다", async () => {
  let frequency: object | undefined = { value: "normal", perDay: 3 };
  let enabled = true;
  personal.request.mockImplementation(async (_, __, action?: { value: string }) => {
    if (action) frequency = { value: action.value, perDay: 1 };
    return { enabled, frequency };
  });
  const asked = () => personal.request.mock.calls.map(([, path, action]) => [path, action]);
  try {
    // 개인 비서가 없는 앱은 묻지도 않는다.
    expect((await renderAccount(NotificationSettings)).button("먼저 말 걸기")).toBeUndefined();
    expect(asked()).toEqual([]);
    personal.server.mockReturnValue(true);
    act(() => root?.unmount());
    const { screen, press } = await renderAccount(NotificationSettings);
    await act(flush);
    const row = () => screen.querySelector('[aria-label="먼저 말 걸기"]')!;
    const chosen = () => row().querySelector('[data-state="on"]')?.textContent;
    // 세지 않는 것과, 세지만 횟수를 다 써도 오는 것도 그 자리에서 알린다.
    expect(row().parentElement!.parentElement!.textContent).toMatch(
      /하루에 3번까지 먼저 말해요\..*중요한 메일은 세지 않아요\..*일정에 관한 알림은 횟수를 다 써도 와요/,
    );
    expect(chosen()).toBe("보통");
    await press("적게");
    await act(flush);
    expect(asked()).toEqual([
      ["today", undefined],
      ["today", { action: "frequency", value: "less" }],
    ]);
    expect(chosen()).toBe("적게");
    // 이미 고른 것은 다시 보내지 않고, 바꾸지 못하면 그대로 두고 알린다.
    await press("적게");
    personal.request.mockRejectedValueOnce(new Error("request"));
    await press("자주");
    await act(flush);
    expect(asked()).toHaveLength(3);
    expect(Alert.alert).toHaveBeenLastCalledWith("먼저 말 걸기", expect.any(String));
    expect(chosen()).toBe("적게");
    // 비서 알림을 꺼 둔 계정에는 멈춰 있다는 것을 알린다.
    act(() => root?.unmount());
    queryClient.clear();
    enabled = false;
    const paused = await renderAccount(NotificationSettings);
    await act(flush);
    expect(paused.screen.textContent).toMatch(/멈춰 있어요.*비서 알림을 다시 켜면/);
    // 이 설정을 모르는 옛 서버에서는 보이지 않는다.
    act(() => root?.unmount());
    queryClient.clear();
    frequency = undefined;
    const old = await renderAccount(NotificationSettings);
    await act(flush);
    expect(old.screen.textContent).not.toContain("하루에");
  } finally {
    personal.server.mockReturnValue(false);
  }
});

it("아침 브리핑은 오전 8시로 켜져 있고, 시각을 고르거나 끄면 바로 바꾼다", async () => {
  let day: object = { enabled: true, morning: "8" };
  personal.request.mockImplementation(async (_, __, action?: { value: string }) => {
    if (action) day = { ...day, morning: action.value };
    return day;
  });
  const show = async (next: object) => {
    day = next;
    act(() => root?.unmount());
    queryClient.clear();
    const shown = await renderAccount(NotificationSettings);
    await act(flush);
    return shown;
  };
  personal.server.mockReturnValue(true);
  try {
    const { screen, press } = await show(day);
    const row = () => screen.querySelector('[aria-label="아침 브리핑"]')!;
    const chosen = () => row().querySelector('[data-state="on"]')?.textContent;
    expect(chosen()).toBe("오전 8시");
    expect(row().parentElement!.parentElement!.textContent).toMatch(
      /연결한 구글 캘린더에서 가져와요/,
    );
    for (const choice of ["오전 11시", "끄기"]) {
      await press(choice);
      await act(flush);
      expect(chosen()).toBe(choice);
    }
    expect(personal.request.mock.calls.flatMap(([, , action]) => action ?? [])).toEqual([
      { action: "morning", value: "11" },
      { action: "morning", value: "off" },
    ]);
    const paused = await show({ enabled: false, morning: "8" });
    expect(paused.screen.textContent).toMatch(/멈춰 있어요.*비서 알림을 다시 켜면/);
    // 이 설정을 모르는 옛 서버에서는 보이지 않는다.
    expect((await show({ enabled: true })).screen.textContent).not.toContain("아침 브리핑");
  } finally {
    personal.server.mockReturnValue(false);
  }
});

it("꺼 둔 비서 알림은 한 번 눌러 다시 켜고, 챙겨 줄 것은 고친 뒤에만 저장한다", async () => {
  let day: object = { enabled: false, interests: "회의 준비" };
  personal.request.mockImplementation(async (_, __, action?: { text?: string }) => {
    if (action?.text === undefined) day = { ...day, ...action };
    else day = { ...day, interests: action.text.trim() };
    return day;
  });
  personal.server.mockReturnValue(true);
  try {
    const { screen, button, press } = await renderAccount(NotificationSettings);
    await act(flush);
    expect(button("저장")).toBeUndefined();
    await press("비서 알림 다시 켜기");
    await act(flush);
    expect(button("비서 알림 다시 켜기")).toBeUndefined();
    const box = screen.querySelector<HTMLInputElement>('[aria-label="이런 걸 챙겨 주세요"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, "운동 ");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // 이 화면을 연 뒤에 웹에서 비서 알림을 껐다. 저장이 다시 켜지 않는다.
    day = { enabled: false, interests: "회의 준비" };
    await press("저장");
    await act(flush);
    expect(button("저장")).toBeUndefined();
    expect(box.value).toBe("운동");
    expect(personal.request.mock.calls.flatMap(([, , action]) => action ?? [])).toEqual([
      { action: "preferences", enabled: true },
      { action: "preferences", text: "운동 " },
    ]);
  } finally {
    personal.server.mockReturnValue(false);
  }
});

it("offers the choice of assistant only on a server that keeps one", async () => {
  const before = await renderAccount(General);
  expect(before.button("My assistant")).toBeUndefined();
  expect(rpc).not.toHaveBeenCalledWith("spaces/list", expect.anything(), expect.anything());
  act(() => root?.unmount());

  queryClient.clear();
  account.me = { ...account.me, mainBotId: null };
  const spaces = [{ id: "space-2", bots: [{ id: "bot-2", name: "비서" }] }];
  const fallback = vi.mocked(rpc).getMockImplementation()!;
  vi.mocked(rpc).mockImplementation(async (...args) =>
    args[0] === "spaces/list" ? ({ spaces } as never) : fallback(...args),
  );
  const { button, press } = await renderAccount(General);
  await act(flush);
  expect(button("My assistant")?.dataset.value).toBe("None");
  account.me = { ...account.me, mainBotId: "bot-far" };
  await act(() => queryClient.refetchQueries());
  await act(flush);
  expect(button("My assistant")?.dataset.value).toBe("Can't be shown here");
  account.me = { ...account.me, mainBotId: "bot-2" };
  await act(() => queryClient.refetchQueries());
  await act(flush);
  vi.mocked(rpc).mockImplementation(fallback);
  expect(button("My assistant")?.dataset.value).toBe("비서");
  await press("My assistant");
  expect(account.push).toHaveBeenLastCalledWith("/main-bot");
});

it("reads and saves the account's model picker preference", async () => {
  account.me = { ...account.me, chatPreferences: { composerModelPicker: true } };
  const { screen } = await renderAccount(General);
  const toggle = screen.querySelector<HTMLButtonElement>('[aria-label="Model picker in chat"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  vi.mocked(rpc).mockImplementationOnce(async () => {
    account.me = { ...account.me, chatPreferences: { composerModelPicker: false } };
    return account.me as never;
  });
  await act(async () => toggle.click());
  expect(rpc).toHaveBeenCalledWith(
    "preferences/update",
    { chatPreferences: { composerModelPicker: false } },
    expect.anything(),
  );
  await act(flush);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

it("turns quiet hours on at 11 PM to 7 AM, and refuses the same start and end", async () => {
  const save = async (quietHours: QuietHours | null, press: () => Promise<void>) => {
    vi.mocked(rpc).mockImplementationOnce(async () => {
      account.me = { ...account.me, chatPreferences: { quietHours } };
      return account.me as never;
    });
    await press();
    await act(flush);
    const update = { chatPreferences: { quietHours } };
    expect(rpc).toHaveBeenCalledWith("preferences/update", update, expect.anything());
  };
  account.me = { ...account.me, timezone: "Asia/Seoul", chatPreferences: { quietHours: null } };
  const { screen, button, press } = await renderAccount(NotificationSettings);
  const row = (label: string) => screen.querySelector(`div[aria-label="${label}"]`)!;
  const pick = (label: string, minute: number) =>
    act(async () =>
      row(label).querySelector<HTMLElement>(`[data-menu-action="choice:${minute}"]`)!.click(),
    );
  const chosen = (label: string) => row(label).querySelector('[data-state="on"]')?.textContent;
  const toggle = button("Quiet hours")!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(row("Starts")).toBeNull();

  await save({ start: 1380, end: 420 }, () => press("Quiet hours"));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(chosen("Starts")).toMatch(/^11:00\sPM$/);
  expect(chosen("Ends at")).toMatch(/^7:00\sAM the next day$/);
  expect(button("Timezone")?.dataset.value).toBe("Asia/Seoul");

  const calls = vi.mocked(rpc).mock.calls.length;
  await pick("Ends at", 1380);
  expect(rpc).toHaveBeenCalledTimes(calls);
  expect(Alert.alert).toHaveBeenCalledWith("Quiet hours", expect.stringContaining("different"));
  expect(chosen("Ends at")).toMatch(/^7:00/);

  await save({ start: 1380, end: 1410 }, () => pick("Ends at", 1410));
  expect(chosen("Ends at")).toMatch(/^11:30\sPM$/);

  vi.mocked(rpc).mockRejectedValueOnce(new Error("offline"));
  await press("Quiet hours");
  await act(flush);
  expect(Alert.alert).toHaveBeenLastCalledWith("Could not save");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await save(null, () => press("Quiet hours"));
  expect(row("Starts")).toBeNull();
});

it("offers no quiet hours when the server has none or the account did not load", async () => {
  account.me = { ...account.me, chatPreferences: { notificationSounds: true } };
  const older = await renderAccount(NotificationSettings);
  expect(older.button("Sound for alerts that need attention")).toBeDefined();
  expect(older.button("Quiet hours")).toBeUndefined();
  await act(async () => root?.unmount());
  queryClient.clear();
  vi.mocked(rpc).mockRejectedValueOnce(new Error("offline"));
  expect((await renderAccount(NotificationSettings)).button("Quiet hours")).toBeUndefined();
});

it("uses the device preference when the account read fails", async () => {
  vi.mocked(rpc).mockRejectedValueOnce(new Error("offline"));
  const { screen } = await renderAccount(General);
  expect(queryClient.getQueryState(accountRpcQuery("me").queryKey)?.status).toBe("error");
  const toggle = screen.querySelector<HTMLButtonElement>('[aria-label="Stream replies"]')!;
  expect(toggle.disabled).toBe(false);
  await act(async () => toggle.click());
  expect(setResponseStreamingPreference).toHaveBeenCalledWith("off");
  expect(rpc).not.toHaveBeenCalledWith("preferences/update", expect.anything(), expect.anything());
});

/** Answers one preference save when the test says so; the account read sees it only then. */
function holdPreferenceSave() {
  const saving = deferred<unknown>();
  const reads = () => vi.mocked(rpc).mock.calls.filter(([method]) => method === "me").length;
  vi.mocked(rpc).mockImplementationOnce(async () => saving.promise as never);
  return { saving, reads };
}

function botStyleButton(screen: HTMLElement, key = "organic") {
  return screen.querySelector<HTMLButtonElement>(
    `[aria-label="Bot style"] [data-menu-action="choice:${key}"]`,
  )!;
}

it("rechecks Custom when the selected Space changes with General open", async () => {
  const { screen } = await renderAccount(General);
  expect(botStyleButton(screen, "custom")).not.toBeNull();
  vi.mocked(rpc).mockResolvedValueOnce({ available: true, canCreateDesigner: false } as never);
  await act(async () => {
    setSelectedSpace("space-2");
    await flush();
  });
  expect(botStyleButton(screen, "custom")).toBeNull();
});

it.each([{ available: false }, { available: true, canCreateDesigner: false }])(
  "removes Custom when generation or bot creation is unavailable (%j)",
  async (generation) => {
    const { screen } = await renderAccount(General);
    expect(botStyleButton(screen, "custom")).not.toBeNull();
    await act(async () => {
      queryClient.setQueryData(rpcQuery("botAvatars/generation").queryKey, generation);
    });
    expect(botStyleButton(screen, "custom")).toBeNull();
    expect(botStyleButton(screen)).not.toBeNull();
  },
);

it("sends a fresh request after reopening while the previous connection is still pending", async () => {
  const { screen } = await renderAccount(General);
  const previous = deferred<unknown>();
  vi.mocked(rpc).mockImplementationOnce(async () => previous.promise as never);
  await act(async () => botStyleButton(screen, "custom").click());
  await act(async () => root?.render(null));
  await act(async () => root?.render(<General />));
  await act(flush);
  const bot = { id: "designer", threadId: "reconnected" };
  vi.mocked(rpc).mockResolvedValueOnce(bot as never);
  await act(async () => botStyleButton(screen, "custom").click());
  await act(flush);
  const scope = composerDraftScope("user-1", bot.id, undefined, bot.threadId)!;
  expect(readComposerDraft(scope).text).toBe(avatarSetRequest.message);
  writeComposerDraft(scope, "My edits", []);
  await act(async () => previous.resolve(bot));
  await act(flush);
  expect(readComposerDraft(scope).text).toBe("My edits");
});

it("retries the same designer when a closed picker succeeds and the current attempt fails", async () => {
  const { screen } = await renderAccount(General);
  const previous = deferred<unknown>();
  const current = deferred<unknown>();
  const bot = { id: "designer", threadId: "overlap" };
  vi.mocked(rpc).mockImplementationOnce(async () => previous.promise as never);
  await act(async () => botStyleButton(screen, "custom").click());
  await act(async () => root?.render(null));
  await act(async () => root?.render(<General />));
  await act(flush);
  vi.mocked(rpc).mockImplementationOnce(async () => current.promise as never);
  await act(async () => botStyleButton(screen, "custom").click());
  await act(async () => previous.resolve(bot));
  await act(flush);
  const reason = "Not enough media balance left this month for this image.";
  await act(async () => current.reject(new Error(reason)));
  await act(flush);
  expect(Alert.alert).toHaveBeenCalledWith(reason);
  vi.mocked(rpc).mockResolvedValueOnce(bot as never);
  await act(async () => botStyleButton(screen, "custom").click());
  await act(flush);
  const requests = vi
    .mocked(rpc)
    .mock.calls.filter(([method]) => method === "botAvatars/createDesigner");
  expect(requests).toHaveLength(3);
  expect(requests[2]?.[1]).toEqual(requests[0]?.[1]);
});

it("keeps a lost designer request scoped to its Space across picker visits", async () => {
  const { screen } = await renderAccount(General);
  for (const [attempt, id] of ["space-1", "space-2", "space-1"].entries()) {
    await act(async () => setSelectedSpace(id));
    await act(flush);
    if (attempt === 0) vi.mocked(rpc).mockRejectedValueOnce(new Error("offline"));
    else vi.mocked(rpc).mockResolvedValueOnce({ id: "designer", threadId: id } as never);
    await act(async () => botStyleButton(screen, "custom").click());
    await act(async () => root?.render(null));
    await act(async () => root?.render(<General />));
    await act(flush);
  }
  const calls = vi
    .mocked(rpc)
    .mock.calls.filter(([method]) => method === "botAvatars/createDesigner");
  expect(calls).toHaveLength(3);
  expect(calls[1]?.[1]).not.toEqual(calls[0]?.[1]);
  expect(calls[2]?.[1]).toEqual(calls[0]?.[1]);
});

it.each(["open", "blurred", "closed", "storage unavailable", "edited from roster"])(
  "keeps the designer draft when General is %s",
  async (state) => {
    const { screen } = await renderAccount(General);
    const created = deferred<unknown>();
    vi.mocked(rpc).mockImplementationOnce(async () => created.promise as never);
    const close = vi.fn();
    const unregister = registerSettingsSheet(close);
    try {
      await act(async () => botStyleButton(screen, "custom").click());
      expect(rpc).toHaveBeenCalledWith(
        "botAvatars/createDesigner",
        { requestId: expect.any(String) },
        expect.anything(),
      );
      if (state === "closed") {
        act(() => root?.unmount());
        root = undefined;
      }
      if (state === "blurred") account.focused = false;
      if (state === "storage unavailable") {
        files.clear();
        failing.create = true;
      }
      const threadId = `thread-${state}`;
      const scope = composerDraftScope("user-1", "designer", undefined, threadId)!;
      const edited = state === "edited from roster";
      if (edited) writeComposerDraft(scope, "My own request", []);
      await act(async () => created.resolve({ id: "designer", threadId }));
      await act(flush);
      expect(readComposerDraft(scope).text).toBe(
        edited ? "My own request" : avatarSetRequest.message,
      );
      if (state === "storage unavailable") {
        expect(Alert.alert).toHaveBeenCalled();
        expect(readComposerDraft({ ...scope, userId: "other" }).text).toBe("");
        writeComposerDraft(scope, "", []);
        expect(readComposerDraft(scope).text).toBe("");
      }
      if (state === "open" || state === "storage unavailable" || edited) {
        expect(close).toHaveBeenCalledBefore(account.push);
        expect(account.push).toHaveBeenCalledWith({
          pathname: "/thread",
          params: { botId: "designer", threadId },
        });
      } else {
        expect(close).not.toHaveBeenCalled();
        expect(account.push).not.toHaveBeenCalled();
      }
    } finally {
      failing.create = false;
      account.focused = true;
      unregister();
    }
  },
);

it("saves an Original choice even when the saved style is absent", async () => {
  const { screen } = await renderAccount(General);

  const { saving, reads } = holdPreferenceSave();
  const before = reads();
  await act(async () => botStyleButton(screen).click());
  expect(rpc).toHaveBeenCalledWith(
    "preferences/update",
    { botAvatarSet: "organic" },
    expect.anything(),
  );
  expect(botStyleButton(screen).dataset.state).toBe("on");
  expect(String(botStyleButton(screen).disabled)).toBe("true");
  account.me = { ...account.me, botAvatarSet: "organic" };
  await act(async () => saving.resolve({}));
  await act(flush);
  expect(reads()).toBe(before + 1);
  expect(botStyleButton(screen).dataset.state).toBe("on");
  expect(String(botStyleButton(screen).disabled)).toBe("false");
});

it("puts the bot style back and releases it when the save fails", async () => {
  account.me = { ...account.me, botAvatarSet: "rakazo" };
  const { screen } = await renderAccount(General);
  const { saving } = holdPreferenceSave();
  await act(async () => botStyleButton(screen).click());
  await act(async () => botStyleButton(screen).click());
  expect(
    vi.mocked(rpc).mock.calls.filter(([method]) => method === "preferences/update"),
  ).toHaveLength(1);
  await act(async () => saving.reject(new Error("offline")));
  await act(flush);
  expect(Alert.alert).toHaveBeenCalledWith("Couldn't update bot style");
  expect(botStyleButton(screen, "rakazo").dataset.state).toBe("on");
  expect(String(botStyleButton(screen).disabled)).toBe("false");
});

async function renderAccount(Screen: () => ReactNode = Account) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Screen />));
  const screen = container;
  const button = (name: string) =>
    Array.from(screen.querySelectorAll("button")).find((node) => node.textContent === name);
  return {
    screen,
    button,
    press: async (name: string) => {
      const target = button(name);
      if (!target) throw new Error(`No ${name} button`);
      await act(async () => target.click());
    },
    type: async (label: string, value: string) => {
      const input = screen.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setValue.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    alert: () => screen.querySelector('[role="alert"]')?.textContent ?? null,
  };
}

it("navigates to sign-in while a silent server still owes the sign-out delivery", async () => {
  const actual = await vi.importActual<typeof ApiAuth>("../auth/api-auth");
  const store = new Map<string, string>([["rakazo.session_token", "session-token"]]);
  vi.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => store.get(key) ?? null);
  vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
    store.set(key, value);
  });
  vi.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => {
    store.delete(key);
  });
  vi.mocked(signOut).mockImplementation(actual.signOut);
  vi.stubGlobal(
    "fetch",
    vi.fn((_input: string) => new Promise<Response>(() => undefined)),
  );

  const view = await renderAccount();
  try {
    vi.useFakeTimers();
    await view.press("Sign out");

    // The screen leaves before the request timeout fires; the device is signed out.
    expect(replaceWithSignIn).toHaveBeenCalled();
    expect(store.has("rakazo.session_token")).toBe(false);
    expect(JSON.parse(store.get("rakazo.pending_sign_out") ?? "[]")).toHaveLength(1);

    // The delivery still runs: it times out and the record waits for retry.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetch).toHaveBeenCalledWith(
      "http://127.0.0.1:3100/api/auth/sign-out",
      expect.anything(),
    );
    expect(JSON.parse(store.get("rakazo.pending_sign_out") ?? "[]")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("switches to another signed-in account with one tap on its row", async () => {
  const other = {
    apiBase: "http://127.0.0.1:3100",
    userId: "user-2",
    email: "work@example.test",
    headers: {},
    leftAt: 1,
  };
  vi.mocked(SecureStore.getItemAsync).mockImplementation(async (key) =>
    key === "rakazo.parked_accounts" ? JSON.stringify([other]) : null,
  );
  await loadParkedAccounts();
  try {
    const view = await renderAccount();
    await view.press("work@example.test");
    await act(flush);
    expect(account.switchAccount).toHaveBeenCalledWith(
      expect.objectContaining({ apiBase: other.apiBase }),
      "user-2",
    );
    expect(account.dismissTo).toHaveBeenCalledWith("/");
  } finally {
    vi.mocked(SecureStore.getItemAsync).mockReset();
    await loadParkedAccounts();
  }
});

it("offers a store update beside the version only when one is available", async () => {
  const view = await renderAccount();
  expect(view.button("Update")).toBeUndefined();
  act(() => root?.unmount());

  storeUpdate.available = true;
  const updatable = await renderAccount();
  await updatable.press("Update");
  expect(storeUpdate.open).toHaveBeenCalled();
});

it("새로 깔아야 할 앱이 있을 때만 설치 단추를 보인다", async () => {
  const view = await renderAccount();
  expect(view.button("새 앱 깔기")).toBeUndefined();
  act(() => root?.unmount());

  phoneInstall.latest = { url: "https://agent.example.org/install/1/Agent.apk", runtime: "new" };
  const installable = await renderAccount();
  await installable.press("새 앱 깔기");
  expect(phoneInstall.open).toHaveBeenCalledWith(phoneInstall.latest);
});

it("offers rating the app only on store builds", async () => {
  const view = await renderAccount();
  expect(view.button("Rate Rakazo")).toBeUndefined();
  act(() => root?.unmount());

  storeReview.url = "https://apps.apple.com/app/rakazo/id6801531099?action=write-review";
  const rateable = await renderAccount();
  await rateable.press("Rate Rakazo");
  expect(storeReview.open).toHaveBeenCalled();
});

it("shows a device haptics switch that follows and saves the local preference", async () => {
  haptics.enabled = false;
  const view = await renderAccount(General);
  const toggle = view.screen.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="Haptics"]',
  );
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  await view.press("Haptics");
  expect(haptics.save).toHaveBeenLastCalledWith(true);
  expect(toggle?.getAttribute("aria-checked")).toBe("true");
  await view.press("Haptics");
  expect(haptics.save).toHaveBeenLastCalledWith(false);
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
});

it("requests the cached haptics loader on each settings visit without repeating it on rerenders", async () => {
  const first = await renderAccount(General);
  expect(haptics.load).toHaveBeenCalledOnce();
  await first.press("Haptics");
  expect(haptics.load).toHaveBeenCalledOnce();
  await act(async () => root?.unmount());
  root = undefined;
  first.screen.remove();
  await renderAccount(General);
  expect(haptics.load).toHaveBeenCalledTimes(2);
});

it("reflects a saved off choice recovered by the settings focus loader", async () => {
  haptics.load.mockImplementationOnce(async () => {
    haptics.enabled = false;
    for (const listener of haptics.listeners) listener();
  });
  const view = await renderAccount(General);
  expect(
    view.screen
      .querySelector('[role="switch"][aria-label="Haptics"]')
      ?.getAttribute("aria-checked"),
  ).toBe("false");
  expect(haptics.load).toHaveBeenCalledOnce();
  expect(haptics.save).not.toHaveBeenCalled();
});

it("keeps a failed off choice in memory and offers a native retry of that same choice", async () => {
  haptics.save.mockRejectedValueOnce(new Error("private device storage failure"));
  const view = await renderAccount(General);
  await view.press("Haptics");
  const toggle = view.screen.querySelector('[role="switch"][aria-label="Haptics"]');
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  expect(Alert.alert).toHaveBeenCalledWith("Haptics", "Could not save", expect.any(Array));
  const buttons = vi.mocked(Alert.alert).mock.lastCall?.[2];
  expect(buttons?.find((button) => button.style === "cancel")?.text).toBe("Cancel");
  const retry = buttons?.find((button) => button.text === "Retry");
  expect(retry).toBeDefined();
  await act(async () => retry?.onPress?.());
  expect(haptics.save.mock.calls).toEqual([[false], [false]]);
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  expect(Alert.alert).toHaveBeenCalledOnce();
});

it("ignores a failed older toggle even when the latest choice has the same value", async () => {
  const fail = deferred<never>();
  haptics.save.mockReturnValueOnce(fail.promise);
  const view = await renderAccount(General);
  await view.press("Haptics");
  await view.press("Haptics");
  await view.press("Haptics");
  await act(async () => fail.reject(new Error("old failure")));
  expect(haptics.save.mock.calls).toEqual([[false], [true], [false]]);
  expect(haptics.enabled).toBe(false);
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("does not let an old retry overwrite a newer preference", async () => {
  haptics.save.mockRejectedValueOnce(new Error("save failed"));
  const view = await renderAccount(General);
  await view.press("Haptics");
  const retry = vi
    .mocked(Alert.alert)
    .mock.lastCall?.[2]?.find((button) => button.text === "Retry");
  await view.press("Haptics");
  expect(haptics.enabled).toBe(true);
  await act(async () => retry?.onPress?.());
  expect(haptics.save.mock.calls).toEqual([[false], [true]]);
  expect(haptics.enabled).toBe(true);
});

it("reports a current failed save and can retry after the account screen closes", async () => {
  const fail = deferred<never>();
  haptics.save.mockReturnValueOnce(fail.promise);
  const view = await renderAccount(General);
  await view.press("Haptics");
  await act(async () => root?.unmount());
  root = undefined;
  await act(async () => fail.reject(new Error("late failure")));
  expect(haptics.enabled).toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith("Haptics", "Could not save", expect.any(Array));
  const retry = vi
    .mocked(Alert.alert)
    .mock.lastCall?.[2]?.find((button) => button.text === "Retry");
  await act(async () => retry?.onPress?.());
  expect(haptics.save.mock.calls).toEqual([[false], [false]]);
});

it("keeps a late failure from an earlier settings visit silent after a newer same-value choice", async () => {
  const fail = deferred<never>();
  haptics.save.mockReturnValueOnce(fail.promise);
  const first = await renderAccount(General);
  await first.press("Haptics");
  await act(async () => root?.unmount());
  root = undefined;
  first.screen.remove();
  const second = await renderAccount(General);
  await second.press("Haptics");
  await second.press("Haptics");
  expect(haptics.enabled).toBe(false);
  await act(async () => fail.reject(new Error("old visit failure")));
  expect(haptics.save.mock.calls).toEqual([[false], [true], [false]]);
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("asks for the current password, shows a failed delete, and signs out after a successful one", async () => {
  const view = await renderAccount(Profile);
  await view.press("Delete account");
  const input = view.screen.querySelector<HTMLInputElement>('input[aria-label="Current password"]');
  expect(input?.type).toBe("password");
  expect(view.button("Delete")?.disabled).toBe(true);

  vi.mocked(deleteAccount).mockRejectedValueOnce(new Error("wrong password"));
  await view.type("Current password", "hunter2");
  await view.press("Delete");
  expect(deleteAccount).toHaveBeenCalledWith("hunter2");
  expect(view.alert()).toBe("wrong password");
  expect(replaceWithSignIn).not.toHaveBeenCalled();

  await view.type("Current password", "correct horse");
  expect(view.alert()).toBeNull();
  await view.press("Delete");
  expect(deleteAccount).toHaveBeenLastCalledWith("correct horse");
  expect(replaceWithSignIn).toHaveBeenCalledWith("/sign-in");
  expect(view.screen.querySelector("section")).toBeNull();
});

it("deletes with the password from the native prompt when one is shown", async () => {
  vi.mocked(promptAccountDeletion).mockReturnValueOnce(true);
  const view = await renderAccount(Profile);
  await view.press("Delete account");
  expect(view.screen.querySelector("section")).toBeNull();
  const [{ onSubmit }] = vi.mocked(promptAccountDeletion).mock.calls[0]!;
  await act(async () => onSubmit("hunter2"));
  expect(deleteAccount).toHaveBeenCalledWith("hunter2");
  expect(replaceWithSignIn).toHaveBeenCalledWith("/sign-in");
});

it("refreshes an expired sign-in proof and keeps the deletion dialog open", async () => {
  vi.mocked(fetchAccountSecurity).mockResolvedValue(
    security({
      hasPassword: false,
      freshOidcAuth: true,
      sso: { name: "Example SSO" },
      ssoLinked: true,
    }),
  );
  const view = await renderAccount(Profile);
  await view.press("Delete account");
  // The proof expires while the dialog is open.
  vi.mocked(fetchAccountSecurity).mockResolvedValue(
    security({
      hasPassword: false,
      freshOidcAuth: false,
      sso: { name: "Example SSO" },
      ssoLinked: true,
    }),
  );
  await view.press("Delete");
  expect(deleteAccount).not.toHaveBeenCalled();
  expect(replaceWithSignIn).not.toHaveBeenCalled();
  expect(view.screen.querySelector("section")).not.toBeNull();
  expect(view.button("Sign in again")?.disabled).toBe(false);
  expect(view.button("Delete")?.disabled).toBe(true);
});

it("deletes with a still-fresh sign-in proof", async () => {
  vi.mocked(fetchAccountSecurity).mockResolvedValue(
    security({ hasPassword: false, freshOidcAuth: true }),
  );
  const view = await renderAccount(Profile);
  await view.press("Delete account");
  await view.press("Delete");
  expect(deleteAccount).toHaveBeenCalledWith(undefined, undefined);
  expect(replaceWithSignIn).toHaveBeenCalledWith("/sign-in");
});

it("submits only a trimmed deletion code, never whitespace", async () => {
  vi.mocked(fetchAccountSecurity).mockResolvedValue(
    security({ hasPassword: false, emailDeletion: true }),
  );
  const view = await renderAccount(Profile);
  await view.press("Delete account");
  await view.press("Send deletion code");
  expect(requestAccountDeletionCode).toHaveBeenCalledOnce();
  const input = view.screen.querySelector<HTMLInputElement>('input[aria-label="Deletion code"]');
  expect(input?.type).toBe("text");

  await view.type("Deletion code", "   ");
  expect(view.button("Delete")?.disabled).toBe(true);
  await view.press("Delete");
  expect(deleteAccount).not.toHaveBeenCalled();

  await view.type("Deletion code", " 123456 ");
  await view.press("Delete");
  expect(deleteAccount).toHaveBeenCalledWith(undefined, "123456");
  expect(replaceWithSignIn).toHaveBeenCalledWith("/sign-in");
});

it.each([undefined, true, false])(
  "respects the password-change policy (%s) while keeping password deletion",
  async (passwordChangeEnabled) => {
    vi.mocked(fetchAccountSecurity).mockResolvedValue(security({ passwordChangeEnabled }));
    const view = await renderAccount(Profile);
    expect(Boolean(view.button("Change password"))).toBe(passwordChangeEnabled !== false);
    await view.press("Delete account");
    await view.type("Current password", "hunter2");
    await view.press("Delete");
    expect(deleteAccount).toHaveBeenCalledWith("hunter2");
  },
);

it("hides password change from an account without a password", async () => {
  vi.mocked(fetchAccountSecurity).mockResolvedValue(
    security({ hasPassword: false, passwordChangeEnabled: true }),
  );
  const view = await renderAccount(Profile);
  expect(view.button("Change password")).toBeUndefined();
});

it.each([false, true])(
  "lists the settings in order, free of server controls (stored owner: %s)",
  async (isDeploymentOwner) => {
    account.me = { ...account.me, isDeploymentOwner };
    const events: unknown[] = [];
    const unregister = registerSettingsSheet(() => events.push("close"));
    account.push.mockImplementation((href: unknown) => events.push(href));
    try {
      const view = await renderAccount();
      const titles = Array.from(
        view.screen.querySelectorAll("[data-row]"),
        (row) => row.textContent,
      );
      const links = [
        "General",
        "Notifications",
        "Models",
        "Approvals",
        "Vault",
        "Computers",
        "Spaces",
        "Memory",
        "Voice",
        "Messaging",
        "Integrations",
        "Skills",
        "Bot templates",
        "Artifacts",
        "Pages shared with you",
      ];
      expect(titles).toEqual([
        "tester@example.test",
        ...links,
        "Usage",
        "Labs",
        "Changelog",
        "Send feedback",
      ]);
      const artifacts = view.button("Artifacts")!;
      expect(artifacts.getAttribute("role")).toBe("button");
      expect(artifacts.dataset.chevron).toBe("right");

      await view.press("Artifacts");
      expect(events).toEqual([
        "close",
        { pathname: "/artifacts", params: { fromSettings: "/account" } },
      ]);
      events.length = 0;
      await view.press("Pages shared with you");
      expect(events).toEqual(["close", "/shared-pages"]);
      // The account row opens a menu; its first action leads to the profile.
      events.length = 0;
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[data-menu-action="account-settings"]')?.click(),
      );
      expect(events).toEqual(["/profile"]);
      for (const [title, href] of [
        ["General", "/general"],
        ["Notifications", "/notifications"],
        ["Models", "/models"],
        ["Vault", "/vault"],
        ["Computers", "/computers"],
        ["Memory", "/memory"],
        ["Messaging", "/messaging"],
        ["Spaces", "/spaces"],
      ]) {
        events.length = 0;
        await view.press(title!);
        expect(events).toEqual([href]);
      }

      // The links wait while signing out.
      vi.mocked(signOut).mockReturnValueOnce(new Promise(() => undefined));
      await view.press("Sign out");
      expect(view.button("Artifacts")!.disabled).toBe(true);
    } finally {
      unregister();
    }
  },
);

it("lists trusted link sites only when there is one, each with a remove action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Profile />));
  expect(container.querySelector('[aria-label="Trusted sites"]')).toBeNull();

  trusted.sites = ["alice.github.io", "example.com"];
  await act(async () => root?.render(<Profile />));
  const group = container.querySelector('[aria-label="Trusted sites"]');
  expect(group?.textContent).toContain("alice.github.io");
  expect(group?.textContent).toContain("example.com");
  const removes = group?.querySelectorAll<HTMLButtonElement>('[data-menu-action="remove"]');
  expect(removes).toHaveLength(2);
  await act(async () => removes?.[1]?.click());
  expect(trusted.remove).toHaveBeenCalledWith("example.com");
  trusted.sites = [];
});

it("shows the approval mode as the Approvals row's value, with Rules only once there are some", async () => {
  let view = await renderAccount();
  const approvals = view.button("Approvals")!;
  expect(approvals.dataset.value).toBe("Ask");
  expect(approvals.dataset.chevron).toBeUndefined();
  // The mode opens a menu in place; there is no screen for it.
  await act(async () => approvals.click());
  expect(account.push).not.toHaveBeenCalled();
  expect(view.button("Rules")).toBeUndefined();

  act(() => root?.unmount());
  container?.remove();
  account.rules = [{ id: "rule-1" }, { id: "rule-2" }];
  view = await renderAccount();
  const titles = Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
  expect(titles.slice(titles.indexOf("Approvals"), titles.indexOf("Approvals") + 3)).toEqual([
    "Approvals",
    "Rules",
    "Vault",
  ]);
  expect(view.button("Rules")!.dataset.value).toBe("2");
  await view.press("Rules");
  expect(account.push).toHaveBeenCalledWith("/approvals");
});

it("혼자 쓰는 비서의 설정은 자주 쓰는 것만 보이고, 나머지는 한 번 눌러 펼친다", async () => {
  personal.server.mockReturnValue(true);
  try {
    const view = await renderAccount();
    const titles = () =>
      Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
    for (const title of ["Notifications", "연결", "Memory", "Approvals", "Vault"])
      expect(titles()).toContain(title);
    const rest = ["Models", "Computers", "Spaces", "Skills", "Changelog"];
    for (const title of rest) expect(titles()).not.toContain(title);
    expect(view.button("Sign out")).toBeDefined();
    await view.press("더 많은 설정");
    for (const title of rest) expect(titles().filter((row) => row === title)).toHaveLength(1);
    expect(titles().filter((row) => row === "Memory")).toHaveLength(1);
    expect(view.button("더 많은 설정")).toBeUndefined();
    await view.press("연결");
    expect(account.push).toHaveBeenCalledWith("/today?section=connections");
  } finally {
    personal.server.mockReturnValue(false);
  }
});

it("hides Messaging when no chat app is connected to the server", async () => {
  account.messaging = { enabled: false };
  const view = await renderAccount();
  const titles = Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
  expect(titles).toContain("Skills");
  expect(titles).not.toContain("Messaging");
});

it("shows the spending limit only once its read says so, and leaves it out when the read fails", async () => {
  const rows = (view: Awaited<ReturnType<typeof renderAccount>>) =>
    Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
  const fallback = vi.mocked(rpc).getMockImplementation()!;
  vi.mocked(rpc).mockImplementation(async (...args) =>
    args[0] === "spendingLimit/get" ? ({ shown: true, limit: null } as never) : fallback(...args),
  );
  const shown = await renderAccount();
  await act(flush);
  expect(rows(shown)).toContain("Spending limit");
  act(() => root?.unmount());

  queryClient.clear();
  vi.mocked(rpc).mockImplementation(async (...args) => {
    if (args[0] === "spendingLimit/get") throw new Error("offline");
    return fallback(...args);
  });
  const failed = await renderAccount();
  await act(flush);
  expect(rows(failed)).not.toContain("Spending limit");
  expect(rows(failed)).toContain("Skills");
  vi.mocked(rpc).mockImplementation(fallback);
});

it("shows the Board shortcut only to accounts that turned it on in Labs", async () => {
  const titles = (view: Awaited<ReturnType<typeof renderAccount>>) =>
    Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
  account.me = { ...account.me, labs: [] };
  const off = await renderAccount();
  expect(titles(off)).toContain("Labs");
  expect(titles(off)).not.toContain("Tasks");
  act(() => root?.unmount());

  account.me = { ...account.me, labs: ["mail", "calendar", "board", "collections"] };
  const on = titles(await renderAccount());
  expect(on).toEqual(expect.arrayContaining(["Mail", "Calendar", "Tasks", "CRM"]));
  expect(on).not.toContain("mail");
  expect(on).not.toContain("calendar");
  expect(on).not.toContain("collections");
});

it.each([{ available: [] }, { available: ["future_lab"] }])(
  "hides Labs when no available feature is known ($available)",
  async ({ available }) => {
    account.me = { ...account.me, labs: ["board"], labsAvailable: available };
    const view = await renderAccount();
    const titles = Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
    expect(titles).not.toContain("Labs");
    expect(titles).toContain("Tasks");
  },
);

it("shows known Labs switches when the server advertises a newer feature", async () => {
  account.me = { ...account.me, labsAvailable: ["board", "future_lab"] };
  const view = await renderAccount(Labs);
  const labels = Array.from(view.screen.querySelectorAll('[role="switch"]'), (control) =>
    control.getAttribute("aria-label"),
  );
  expect(labels).toEqual(["Tasks"]);
});

it("holds a Labs switch while it saves, then reads the account again", async () => {
  account.me = { ...account.me, labs: [] };
  const view = await renderAccount(Labs);
  const board = () =>
    view.screen.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Tasks"]')!;
  expect(board().getAttribute("aria-checked")).toBe("false");

  const { saving, reads } = holdPreferenceSave();
  const before = reads();
  await act(async () => board().click());
  expect(rpc).toHaveBeenCalledWith(
    "preferences/update",
    { labToggle: { feature: "board", enabled: true } },
    expect.anything(),
  );
  expect(board().getAttribute("aria-checked")).toBe("true");
  expect(board().disabled).toBe(true);
  account.me = { ...account.me, labs: ["board"] };
  await act(async () => saving.resolve({}));
  await act(flush);
  expect(reads()).toBe(before + 1);
  expect(board().getAttribute("aria-checked")).toBe("true");
  expect(board().disabled).toBe(false);
});

it("turns a Labs switch back and releases it when the save fails", async () => {
  account.me = { ...account.me, labs: ["board"] };
  const view = await renderAccount(Labs);
  const board = () =>
    view.screen.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Tasks"]')!;
  const { saving } = holdPreferenceSave();
  await act(async () => board().click());
  expect(rpc).toHaveBeenLastCalledWith(
    "preferences/update",
    { labToggle: { feature: "board", enabled: false } },
    expect.anything(),
  );
  expect(board().getAttribute("aria-checked")).toBe("false");
  await act(async () => saving.reject(new Error("offline")));
  await act(flush);
  expect(board().getAttribute("aria-checked")).toBe("true");
  expect(board().disabled).toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith("Labs", "offline");
});

it("starts one sign-out when Sign out is tapped again while the warning is open", async () => {
  vi.mocked(hasUnsentSends).mockReturnValue(true);
  try {
    const view = await renderAccount();
    await view.press("Sign out");
    await view.press("Sign out");
    expect(Alert.alert).toHaveBeenCalledOnce();
    const buttons = vi.mocked(Alert.alert).mock.calls[0]![2]!;
    await act(async () => buttons[1]!.onPress?.());
    expect(signOut).toHaveBeenCalledOnce();
  } finally {
    vi.mocked(hasUnsentSends).mockReturnValue(false);
  }
});

it("warns before sign-out deletes unsent messages and keeps them on cancel", async () => {
  vi.mocked(hasUnsentSends).mockReturnValue(true);
  try {
    const view = await renderAccount();
    await view.press("Sign out");
    expect(Alert.alert).toHaveBeenCalledOnce();
    const buttons = vi.mocked(Alert.alert).mock.calls[0]![2]!;
    expect(buttons[0]!.text).toBe("Cancel");
    expect(buttons[1]!.text).toBe("Sign out anyway");
    // Nothing is cleared while the alert is open or after Cancel.
    expect(signOut).not.toHaveBeenCalled();
    await act(async () => buttons[0]!.onPress?.());
    expect(signOut).not.toHaveBeenCalled();
    expect(replaceWithSignIn).not.toHaveBeenCalled();

    await view.press("Sign out");
    const confirm = vi.mocked(Alert.alert).mock.calls[1]![2]!;
    await act(async () => confirm[1]!.onPress?.());
    expect(signOut).toHaveBeenCalledOnce();
    expect(replaceWithSignIn).toHaveBeenCalled();
  } finally {
    vi.mocked(hasUnsentSends).mockReturnValue(false);
  }
});

it("hangs up the active call before signing out", async () => {
  const view = await renderAccount();
  const order: string[] = [];
  vi.mocked(endCallBeforeSessionEnd).mockImplementationOnce(async () => {
    order.push("hang-up");
  });
  vi.mocked(signOut).mockImplementationOnce(async () => {
    order.push("sign-out");
  });
  await view.press("Sign out");
  expect(order).toEqual(["hang-up", "sign-out"]);
});

it("shows subscription allowances and credits only for members who have them", async () => {
  let view = await renderAccount();
  let titles = Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
  expect(titles).not.toContain("Session");
  expect(titles).not.toContain("Credits");

  act(() => root?.unmount());
  container?.remove();
  account.plans = [
    {
      credentialId: "c1",
      name: "Claude",
      label: "Claude",
      status: "ok",
      fetchedAt: "2026-11-10T12:00:00.000Z",
      windows: [{ period: "session", usedPercent: 37.6, resetsAt: null }],
    },
    {
      credentialId: "c2",
      name: "ChatGPT",
      label: "work@example.com",
      status: "unavailable",
      fetchedAt: null,
      windows: [],
    },
  ];
  account.billing = { funding: "credits", balanceUsd: 12.5 };
  view = await renderAccount();
  titles = Array.from(view.screen.querySelectorAll("[data-row]"), (row) => row.textContent);
  expect(titles).toContain("Session");
  expect(titles).toContain("Allowance unavailable right now.");
  expect(view.button("Session")!.dataset.value).toBe("62% left");
  expect(view.button("Credits")!.dataset.value).toBe("$12.50 left");
});

it("marks a cost some calls did not report as a lower bound", async () => {
  account.usage = { costUsd: 0.001 };
  let view = await renderAccount();
  expect(view.button("Usage")!.dataset.value).toBe("<$0.01");

  act(() => root?.unmount());
  container?.remove();
  account.usage = { ...account.usage, partial: ["costUsd"] };
  view = await renderAccount();
  expect(view.button("Usage")!.dataset.value).toBe("$0.00+");
});

it("shows the Server row in Account only when another server is saved or active", async () => {
  const custom = "https://custom.example.test";
  let view = await renderAccount();
  expect(view.button("Server")).toBeUndefined();

  act(() => root?.unmount());
  container?.remove();
  await recordSavedServer(custom, {});
  try {
    view = await renderAccount();
    expect(view.button("Server")).toBeDefined();
    const addServer = view.screen.querySelector(
      '[data-menu-action="add-server"]',
    ) as HTMLButtonElement | null;
    expect(addServer).not.toBeNull();
    await act(async () => addServer!.click());
    expect(account.push).toHaveBeenCalledWith({ pathname: "/server", params: { mode: "add" } });
  } finally {
    await removeSavedServer(custom);
  }
});

it("blocks sign-out during a pending server switch and skips dismissing if Account loses focus", async () => {
  const custom = "https://custom.example.test";
  const save = deferred<{ ok: true }>();
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ json: { ok: true } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  account.saveApiBase.mockReset();
  account.saveApiBase.mockImplementationOnce(() => save.promise);
  account.dismissTo.mockReset();
  account.focused = true;
  await recordSavedServer(custom, {});
  try {
    const view = await renderAccount();
    const serverItem = view.screen.querySelector(
      `[data-menu-action="server:${custom}"]`,
    ) as HTMLButtonElement | null;
    expect(serverItem).not.toBeNull();
    await act(async () => {
      serverItem!.click();
      await flush();
    });
    expect(account.saveApiBase).toHaveBeenCalledOnce();
    await view.press("Sign out");
    expect(signOut).not.toHaveBeenCalled();

    account.focused = false;
    await act(async () => {
      save.resolve({ ok: true });
      await flush();
    });
    expect(account.dismissTo).not.toHaveBeenCalled();
  } finally {
    account.focused = true;
    fetchSpy.mockRestore();
    await removeSavedServer(custom);
  }
});
