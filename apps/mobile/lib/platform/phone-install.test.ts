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
  own: true,
  read: vi.fn(),
  show: (_visible: boolean) => {},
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
vi.mock("@tanstack/react-query", () => ({ useQuery: s.read }));
vi.mock("../api/api", () => ({ currentApiBase: () => "https://agent.example.org" }));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../meetings/personal-api", () => ({ requestPersonal: s.request }));
vi.mock("../query/query", () => ({
  queryClient: { fetchQuery: (read: { queryFn: () => unknown }) => read.queryFn() },
}));
vi.mock("../settings/personal-server", () => ({ personalServer: () => s.own }));
vi.mock("./app-foreground", () => ({
  isAppVisible: () => s.visible,
  subscribeAppVisible: (listener: (visible: boolean) => void) => {
    s.show = listener;
    return () => {};
  },
}));
vi.mock("./open-url", () => ({ openExternalUrl: s.open }));

import { usePhoneInstall, watchPhoneInstall } from "./phone-install";

const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(s, { os: "android", own: true, visible: true, busy: false, asked: null });
  s.latest = { url: "https://agent.example.org/install/1/Agent.apk", runtime: "new" };
  s.request.mockImplementation(async () => s.latest);
});

it("새로 깔아야 하면 한 번만 알리고, 받기를 누르면 설치 파일을 연다", async () => {
  watchPhoneInstall(() => s.busy);
  await settle();
  expect(s.request).toHaveBeenCalledWith(1, "installer");
  expect(s.alert).toHaveBeenCalledTimes(1);
  s.alert.mock.calls[0]?.[2][1].onPress();
  expect(s.open).toHaveBeenCalledWith(s.latest.url);

  s.show(true);
  await settle();
  expect(s.alert).toHaveBeenCalledTimes(1);

  s.latest.runtime = "newer";
  s.show(true);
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
  s.show(true);
  await settle();
  expect(s.alert).not.toHaveBeenCalled();
  s.show(true);
  await settle();
  expect(s.alert).toHaveBeenCalledTimes(1);
});

it("앱 잠금을 풀어 보이기 시작하면 알린다", async () => {
  s.visible = false;
  watchPhoneInstall(() => s.busy);
  await settle();
  expect(s.request).not.toHaveBeenCalled();
  s.visible = true;
  s.show(true);
  await settle();
  expect(s.alert).toHaveBeenCalledTimes(1);
});

it("다른 서버와 아이폰에서는 묻지 않고, 다른 곳의 설치 주소는 알리지 않는다", async () => {
  s.own = false;
  watchPhoneInstall(() => false);
  s.own = true;
  s.os = "ios";
  watchPhoneInstall(() => false);
  await settle();
  expect(s.request).not.toHaveBeenCalled();

  s.os = "android";
  for (const url of [
    "https://other.example/install/1/Agent.apk",
    "https://agent.example.org.other.example/install/1/Agent.apk",
    "https://agent.example.org/elsewhere",
  ]) {
    s.latest.url = url;
    s.show(true);
    await settle();
  }
  expect(s.request).toHaveBeenCalledTimes(3);
  expect(s.alert).not.toHaveBeenCalled();
});

it("설정에는 새로 깔아야 할 때만 설치 주소를 준다", () => {
  s.read.mockReturnValue({ data: s.latest });
  expect(usePhoneInstall()).toEqual(s.latest);
  expect(s.read.mock.calls[0]?.[0].enabled).toBe(true);
  s.read.mockReturnValue({ data: { ...s.latest, runtime: "old" } });
  expect(usePhoneInstall()).toBeNull();
  s.read.mockReturnValue({ data: undefined });
  s.own = false;
  expect(usePhoneInstall()).toBeNull();
  expect(s.read.mock.calls.at(-1)?.[0].enabled).toBe(false);
});
