import type { Directions } from "@rakazo/contracts";
import type { placeTarget } from "@rakazo/core";
import { mapAppUrls, webDirectionsUrl, webMapUrl } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Linking, Platform } from "react-native";

/**
 * Opens a link outside the app. The system can refuse even a web page (no default browser,
 * restrictions, an app switch in progress), so a web page then opens in the in-app browser.
 * Only a web address reaches the opener: another scheme can start an app or a privileged action.
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  const opened = await bestEffort(
    "open link",
    // The executor turns an opener that throws synchronously into a rejection.
    new Promise((resolve) => resolve(Linking.openURL(url))).then(() => true),
  );
  if (opened) return;
  await bestEffort(
    "open link in browser",
    import("expo-web-browser").then((browser) => browser.openBrowserAsync(url)),
  );
}

/**
 * Opens a model provider's web page. Android hands provider links to the provider's own app
 * (chatgpt.com opens the ChatGPT app), which has neither the web security settings nor the
 * device-code page, so they open in a browser tab there: a sheet over the lower half of the
 * screen where the browser supports it, so Rakazo stays readable above the page. Resolves true
 * while that sheet is open; `onClose` runs once it closes.
 */
export async function openProviderPage(url: string, onClose?: () => void): Promise<boolean> {
  if (Platform.OS !== "android") {
    await Linking.openURL(url);
    return false;
  }
  const { requireOptionalNativeModule } = await import("expo-modules-core");
  const sheet = requireOptionalNativeModule<PartialTabModule>("RakazoPartialTab");
  if (sheet) {
    const closed = sheet.addListener("onClose", () => {
      closed.remove();
      onClose?.();
    });
    if (await bestEffort("open sign-in sheet", sheet.open(url))) return true;
    closed.remove();
  }
  const browser = await import("expo-web-browser");
  await browser.openBrowserAsync(url);
  return false;
}

type PartialTabModule = {
  open(url: string): Promise<boolean>;
  addListener(event: "onClose", listener: () => void): { remove(): void };
};

/** Opens the system mail composer for a fixed support address. Returns false if unavailable. */
export async function openMailto(address: string): Promise<boolean> {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) && openInApp(`mailto:${address}`);
}

/**
 * Opens the mail app on a new message the user can change before sending it. An address that is not
 * exactly one plain address leaves the recipient empty. Returns false if unavailable. Unlike
 * `openInApp` it logs nothing: the system's error repeats the whole URL, which holds the message.
 */
export async function openMailDraft(mail: {
  to: string;
  subject: string;
  body: string;
}): Promise<boolean> {
  const one = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(mail.to);
  const to = one ? mail.to.replaceAll("+", "%2B") : "";
  try {
    const subject = encodeURIComponent(mail.subject);
    const body = encodeURIComponent(mail.body.replace(/\r?\n/g, "\r\n"));
    await Linking.openURL(`mailto:${to}?subject=${subject}&body=${body}`);
    return true;
  } catch {
    return false;
  }
}

/** Hands an address to the app that opens it. Returns false when none does. */
async function openInApp(url: string): Promise<boolean> {
  const open = new Promise((resolve) => resolve(Linking.openURL(url)));
  return (
    (await bestEffort(
      "open app",
      open.then(() => true),
    )) === true
  );
}

/** Opens the dialer with a number filled in; the user places the call. Returns false if unavailable. */
export async function openDialer(number: string): Promise<boolean> {
  return /^\+?\d{3,15}$/.test(number) && openInApp(`tel:${number}`);
}

/**
 * Shows an address in the map app the user chose, on Android. Returns false when none opens (only
 * trying tells: canOpenURL says no without a manifest query), and on iPhone, where the caller opens
 * a web map instead.
 */
export async function openMapApp(address: string): Promise<boolean> {
  return Platform.OS === "android" && openInApp(`geo:0,0?q=${encodeURIComponent(address)}`);
}

/** 일정의 장소를 지도에서 연다. 화상 회의 주소는 지도 대신 `openLink`(열기 전에 묻는 링크)로 연다. */
export async function openPlace(
  target: NonNullable<ReturnType<typeof placeTarget>>,
  openLink: (url: string) => void,
): Promise<void> {
  if ("link" in target) openLink(target.link);
  else if (!(await openMapApp(target.map))) await openExternalUrl(webMapUrl(target.map));
}

/**
 * 길찾기 단추가 부른다. 이 폰에 있는 지도 앱으로, 없으면 웹 지도로 연다. 앱이 있는지는 열어 보아야
 * 안다. `openMapApp`과 같은 까닭이다.
 */
export async function openDirections(directions: Directions): Promise<void> {
  const { applicationId } = await import("expo-application");
  for (const url of mapAppUrls(directions, applicationId ?? "")) if (await openInApp(url)) return;
  await openExternalUrl(webDirectionsUrl(directions));
}

/**
 * Opens the phone's own new-event form, where the user can change the event before saving it.
 * The form needs no calendar permission. Returns false if unavailable.
 */
export async function openNewCalendarEvent(event: {
  title: string;
  startDate: Date;
  endDate: Date;
}): Promise<boolean> {
  const opened = await bestEffort(
    "open calendar form",
    import("expo-calendar/legacy")
      .then((calendar) => calendar.createEventInCalendarAsync(event))
      .then(() => true),
  );
  return opened === true;
}
