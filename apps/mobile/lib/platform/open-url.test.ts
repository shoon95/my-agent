import { beforeEach, expect, it, vi } from "vitest";
import {
  openDialer,
  openDirections,
  openExternalUrl,
  openMailDraft,
  openMapApp,
  openNewCalendarEvent,
  openPlace,
  openProviderPage,
} from "./open-url";

const mocks = vi.hoisted(() => ({
  openURL: vi.fn(),
  openBrowserAsync: vi.fn(),
  createEventInCalendarAsync: vi.fn(),
  platform: { OS: "ios" },
  sheet: null as null | {
    open: ReturnType<typeof vi.fn>;
    addListener: ReturnType<typeof vi.fn>;
  },
}));
vi.mock("react-native", () => ({ Linking: { openURL: mocks.openURL }, Platform: mocks.platform }));
vi.mock("expo-web-browser", () => ({ openBrowserAsync: mocks.openBrowserAsync }));
vi.mock("expo-calendar/legacy", () => ({
  createEventInCalendarAsync: mocks.createEventInCalendarAsync,
}));
vi.mock("expo-application", () => ({ applicationId: "app.example.test" }));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => mocks.sheet }));

beforeEach(() => {
  mocks.platform.OS = "ios";
  mocks.sheet = null;
  mocks.openURL.mockReset().mockResolvedValue(true);
  mocks.openBrowserAsync.mockReset().mockResolvedValue({ type: "opened" });
});

it("opens a link through the system", async () => {
  await openExternalUrl("https://example.test/terms/");
  expect(mocks.openURL).toHaveBeenCalledWith("https://example.test/terms/");
  expect(mocks.openBrowserAsync).not.toHaveBeenCalled();
});

it("opens a web page the system refuses in the in-app browser", async () => {
  mocks.openURL.mockRejectedValue(new Error("Unable to open URL: https://example.test/terms/"));
  await openExternalUrl("https://example.test/terms/");
  expect(mocks.openBrowserAsync).toHaveBeenCalledWith("https://example.test/terms/");
});

it("falls back when the system opener throws instead of rejecting", async () => {
  mocks.openURL.mockImplementation(() => {
    throw new Error("Could not open URL");
  });
  await openExternalUrl("https://example.test/terms/");
  expect(mocks.openBrowserAsync).toHaveBeenCalledWith("https://example.test/terms/");
});

it("never hands another scheme to the system opener", async () => {
  await openExternalUrl("javascript:alert(1)");
  await openExternalUrl("file:///etc/passwd");
  await openExternalUrl("rakazo://auth/callback?token=secret");
  expect(mocks.openURL).not.toHaveBeenCalled();
  expect(mocks.openBrowserAsync).not.toHaveBeenCalled();
});

it("settles without a browser fallback when nothing can open the link", async () => {
  mocks.openURL.mockRejectedValue(new Error("No Activity found to handle Intent"));
  await expect(openExternalUrl("example")).resolves.toBeUndefined();
  expect(mocks.openBrowserAsync).not.toHaveBeenCalled();
  mocks.openBrowserAsync.mockRejectedValue(new Error("no browser"));
  await expect(openExternalUrl("https://example.test/")).resolves.toBeUndefined();
});

it("opens provider pages in a browser tab on Android, where the provider's app would take them", async () => {
  await openProviderPage("https://chatgpt.com/#settings/Security");
  expect(mocks.openURL).toHaveBeenCalledWith("https://chatgpt.com/#settings/Security");
  mocks.platform.OS = "android";
  mocks.openURL.mockClear();
  await openProviderPage("https://chatgpt.com/#settings/Security");
  expect(mocks.openURL).not.toHaveBeenCalled();
  expect(mocks.openBrowserAsync).toHaveBeenCalledWith("https://chatgpt.com/#settings/Security");
});

it("keeps Rakazo visible above an Android sheet and reports when it closes", async () => {
  mocks.platform.OS = "android";
  let close = () => {};
  const remove = vi.fn();
  mocks.sheet = {
    open: vi.fn().mockResolvedValue(true),
    addListener: vi.fn((_event: string, listener: () => void) => {
      close = listener;
      return { remove };
    }),
  };
  const onClose = vi.fn();
  await expect(openProviderPage("https://auth.openai.com/codex/device", onClose)).resolves.toBe(
    true,
  );
  expect(mocks.openBrowserAsync).not.toHaveBeenCalled();
  close();
  expect(onClose).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();

  mocks.sheet.open.mockResolvedValue(false);
  await expect(openProviderPage("https://auth.openai.com/codex/device")).resolves.toBe(false);
  expect(mocks.openBrowserAsync).toHaveBeenCalledWith("https://auth.openai.com/codex/device");
});

it("fills in the dialer with a phone number and nothing else", async () => {
  await expect(openDialer("+821012345678")).resolves.toBe(true);
  expect(mocks.openURL).toHaveBeenCalledExactlyOnceWith("tel:+821012345678");
  for (const other of ["*21*01012345678#", "010-1234-5678", "https://example.test", "12", ""])
    await expect(openDialer(other)).resolves.toBe(false);
  expect(mocks.openURL).toHaveBeenCalledTimes(1);
  mocks.openURL.mockRejectedValue(new Error("No Activity found to handle Intent"));
  await expect(openDialer("119")).resolves.toBe(false);
});

it("shows an address in Android's map app, and says when there is none, as on iPhone", async () => {
  mocks.platform.OS = "android";
  await expect(openMapApp("서울 중구 A&B길 1#2")).resolves.toBe(true);
  expect(mocks.openURL).toHaveBeenCalledExactlyOnceWith(
    "geo:0,0?q=%EC%84%9C%EC%9A%B8%20%EC%A4%91%EA%B5%AC%20A%26B%EA%B8%B8%201%232",
  );
  mocks.openURL.mockRejectedValue(new Error("No Activity found to handle Intent"));
  await expect(openMapApp("서울 중구 세종대로 110")).resolves.toBe(false);
  mocks.platform.OS = "ios";
  await expect(openMapApp("서울 중구 세종대로 110")).resolves.toBe(false);
  expect(mocks.openURL).toHaveBeenCalledTimes(2);
});

it("opens an event's place in the map app or a web map, and a meeting link through the prompt", async () => {
  const confirm = vi.fn();
  mocks.platform.OS = "android";
  await openPlace({ map: "Pier 39" }, confirm);
  mocks.platform.OS = "ios";
  await openPlace({ map: "Pier 39" }, confirm);
  expect(mocks.openURL.mock.calls.map(([url]) => url)).toEqual([
    "geo:0,0?q=Pier%2039",
    "https://www.google.com/maps/search/?api=1&query=Pier%2039",
  ]);
  expect(confirm).not.toHaveBeenCalled();
  await openPlace({ link: "https://meet.example.test/a" }, confirm);
  expect(confirm).toHaveBeenCalledExactlyOnceWith("https://meet.example.test/a");
  expect(mocks.openURL).toHaveBeenCalledTimes(2);
});

const NAVER = "nmap://search?query=Pier%2039&appname=app.example.test";
const KAKAO = "kakaomap://search?q=Pier%2039";
const WEB = "https://www.google.com/maps/dir/?api=1&destination=Pier%2039&travelmode=walking";
it.each([
  ["네이버 지도가 있으면 그 앱만 연다", ["nmap", "kakaomap", "https"], [NAVER]],
  ["카카오맵만 있으면 카카오맵을 연다", ["kakaomap", "https"], [NAVER, KAKAO]],
  ["지도 앱이 없으면 웹 지도를 연다", ["https"], [NAVER, KAKAO, WEB]],
])("길찾기: %s", async (_, installed, tried) => {
  mocks.openURL.mockImplementation(async (url: string) => {
    if (!installed.includes(url.split(":")[0]!)) throw new Error("No Activity found");
  });
  await openDirections({ destination: "Pier 39", by: "walking" });
  expect(mocks.openURL.mock.calls.map(([url]) => url)).toEqual(tried);
});

it("길찾기: 출발지를 정했으면 두 곳을 함께 받는 웹 지도를 바로 연다", async () => {
  await openDirections({ destination: "Pier 39", from: "Coit Tower", by: "walking" });
  const web = WEB.replace("&dest", "&origin=Coit%20Tower&dest");
  expect(mocks.openURL).toHaveBeenCalledExactlyOnceWith(web);
});

it("reports whether the phone's new-event form opened", async () => {
  const event = { title: "치과", startDate: new Date(0), endDate: new Date(1) };
  mocks.createEventInCalendarAsync.mockResolvedValue({ action: "done" });
  await expect(openNewCalendarEvent(event)).resolves.toBe(true);
  expect(mocks.createEventInCalendarAsync).toHaveBeenCalledWith(event);
  mocks.createEventInCalendarAsync.mockRejectedValue(new Error("No Activity found"));
  await expect(openNewCalendarEvent(event)).resolves.toBe(false);
});

it("메일 초안은 글자 그대로 넘기고, 주소 하나가 아니면 받는 칸을 비운다", async () => {
  const subject = "Re: 견적 50% & 일정?";
  const body = "안녕하세요.\n[파일 이름]을 보내요. a=1&b=2#3 + 😀";
  const open = async (to: string) => {
    mocks.openURL.mockClear();
    expect(await openMailDraft({ to, subject, body })).toBe(true);
    return mocks.openURL.mock.calls[0]![0] as string;
  };
  const url = await open("kim.a+b@mail.example.com");
  expect(url).toMatch(/^mailto:kim\.a%2Bb@mail\.example\.com\?subject=[^&?#+\s]+&body=[^&?#+\s]+$/);
  const read = new URL(url).searchParams;
  expect([...read.keys()]).toEqual(["subject", "body"]);
  expect(read.get("subject")).toBe(subject);
  expect(read.get("body")).toBe(body.replace("\n", "\r\n"));
  for (const wrong of [
    "",
    "lee@example.com 외 2명",
    "a@example.com,b@example.com",
    "a?bcc=b@example.com",
    "a%2Cb@example.com",
    "kim@example",
    "김@example.com",
  ])
    expect(await open(wrong)).toMatch(/^mailto:\?subject=/);
});

it("메일 앱이 없으면 못 열었다고 하고, 받는 이와 글이 든 오류를 기록하지 않는다", async () => {
  const written = vi.spyOn(console, "warn").mockImplementation(() => {});
  const draft = { to: "kim@example.com", subject: "문의", body: "본문" };
  for (const fail of [
    () => Promise.reject(new Error("Could not open URL")),
    () => {
      throw new Error("Invalid URL");
    },
  ]) {
    mocks.openURL.mockImplementation(fail);
    expect(await openMailDraft(draft)).toBe(false);
  }
  expect(written).not.toHaveBeenCalled();
  written.mockRestore();
});
