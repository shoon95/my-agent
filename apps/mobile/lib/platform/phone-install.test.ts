import { beforeEach, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  os: "android",
  visible: true,
  busy: false,
  latest: { url: "https://agent.example.org/install/1/Agent.apk", runtime: "new" },
  asked: null as string | null,
  alert: vi.fn(),
  request: vi.fn(),
  open: vi.fn(),
  active: (_state: string) => {},
}));
vi.mock("react-native", () => ({
  Alert: { alert: s.alert },
  Platform: {
    get OS() {
      return s.os;
    },
  },
}));
vi.mock("expo-updates", () => ({ isEnabled: true, runtimeVersion: "old" }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => s.asked,
  setItemAsync: async (_key: string, value: string) => {
    s.asked = value;
  },
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: vi.fn() }));
vi.mock("../api/api", () => ({ currentApiBase: () => "https://agent.example.org" }));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../meetings/personal-api", () => ({ requestPersonal: s.request }));
vi.mock("../query/query", () => ({
  queryClient: { fetchQuery: (read: { queryFn: () => unknown }) => read.queryFn() },
}));
vi.mock("./app-foreground", () => ({
  isAppVisible: () => s.visible,
  subscribeAppState: (listener: (state: string) => void) => {
    s.active = listener;
    return () => {};
  },
}));
vi.mock("./open-url", () => ({ openExternalUrl: s.open }));

import { watchPhoneInstall } from "./phone-install";

const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("EXPO_PUBLIC_MOA", "1");
  Object.assign(s, { os: "android", visible: true, busy: false, asked: null });
  s.latest.runtime = "new";
  s.request.mockImplementation(async () => s.latest);
});

it("새로 깔아야 하면 한 번만 알리고, 받기를 누르면 설치 파일을 연다", async () => {
  watchPhoneInstall(() => s.busy);
  await settle();
  expect(s.request).toHaveBeenCalledWith(1, "installer");
  expect(s.alert).toHaveBeenCalledTimes(1);
  s.alert.mock.calls[0]?.[2][1].onPress();
  expect(s.open).toHaveBeenCalledWith(s.latest.url);

  s.active("active");
  await settle();
  expect(s.alert).toHaveBeenCalledTimes(1);

  s.latest.runtime = "newer";
  s.active("active");
  await settle();
  expect(s.alert).toHaveBeenCalledTimes(2);
});

it("깔린 앱과 지문이 같으면 알리지 않는다", async () => {
  s.latest.runtime = "old";
  watchPhoneInstall(() => s.busy);
  await settle();
  expect(s.alert).not.toHaveBeenCalled();
});

it("통화 중이거나 물어보지 못했으면 다음에 볼 때 알린다", async () => {
  s.busy = true;
  watchPhoneInstall(() => s.busy);
  await settle();
  expect(s.request).not.toHaveBeenCalled();
  s.busy = false;
  s.request.mockRejectedValueOnce(Error("login"));
  s.active("active");
  await settle();
  expect(s.alert).not.toHaveBeenCalled();
  s.active("active");
  await settle();
  expect(s.alert).toHaveBeenCalledTimes(1);
});

it("일반 앱과 아이폰에서는 묻지 않는다", async () => {
  vi.stubEnv("EXPO_PUBLIC_MOA", "");
  watchPhoneInstall(() => false);
  vi.stubEnv("EXPO_PUBLIC_MOA", "1");
  s.os = "ios";
  watchPhoneInstall(() => false);
  await settle();
  expect(s.request).not.toHaveBeenCalled();
});
