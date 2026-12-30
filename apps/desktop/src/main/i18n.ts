import type { TextDirection } from "@rakazo/core/text-direction";
import { textDirectionForLocale } from "@rakazo/core/text-direction";
import { translate } from "@rakazo/core/translate";
import { matchUiLocale } from "@rakazo/core/ui-locale";
import { withPersonalName, withPersonalNames } from "@rakazo/i18n/personal-name";
import type { DesktopCatalogTag, DesktopMessages } from "./locale-catalogs.js";
import { desktopCatalogTags, loadDesktopCatalog } from "./locale-catalogs.js";

export type DesktopLocale = "en" | DesktopCatalogTag;
const ENGLISH_MESSAGES: DesktopMessages = {};
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;

let activeLocale: DesktopLocale = "en";
let activeMessages = ENGLISH_MESSAGES;
let reportedLocale: string | null = null;
/** The language last written to disk, so the same one is not written twice. */
let writtenLocale: string | null = null;
let saving: Promise<void> = Promise.resolve();

export function t(message: string, values?: Record<string, string | number>): string {
  // 이름은 우리 문구에서만 바꾸고 값은 나중에 채운다. 받는 사람 주소처럼 확인받을 값은 그대로 보여야 한다.
  return translate(ENGLISH_MESSAGES, shownName(translate(activeMessages, message)), values);
}

/** `EXPO_PUBLIC_MOA=1`로 만든 앱에서는 글 속의 앱 이름을 모아로 보여 준다. */
export function shownName(text: string): string {
  return process.env.EXPO_PUBLIC_MOA === "1" ? withPersonalName(text) : text;
}

export function desktopLocale(): DesktopLocale {
  return activeLocale;
}

/** The active translations, keyed by the English text; empty for English. */
export function desktopMessages(): DesktopMessages {
  if (process.env.EXPO_PUBLIC_MOA !== "1") return activeMessages;
  // 설정과 연결 끊김 화면은 이 목록에 있는 글만 바꾼다. 영어는 목록이 비어 있으므로 한국어 목록의
  // 영어 원문을 쓰고, 이름만 적힌 자리도 함께 넣는다.
  const english = Object.keys(loadDesktopCatalog("ko") ?? {}).map((text) => [text, text]);
  return withPersonalNames({
    ...(activeLocale === "en" ? Object.fromEntries(english) : activeMessages),
    Rakazo: "Rakazo",
  });
}

function activateLocale(locale: DesktopLocale): void {
  const messages = locale === "en" ? ENGLISH_MESSAGES : loadDesktopCatalog(locale);
  activeLocale = messages === undefined ? "en" : locale;
  activeMessages = messages ?? ENGLISH_MESSAGES;
}

export function desktopDirection(): TextDirection {
  return textDirectionForLocale(activeLocale);
}

/** An error whose message stays English for error reports and shows `detail` to the person. */
export function withDetail<E extends Error>(error: E, detail: string): E & { detail: string } {
  return Object.assign(error, { detail });
}

/** The translated text an error carries for the person, if it was given one. */
export function errorDetail(error: unknown): string | undefined {
  const detail = (error as { detail?: unknown } | null)?.detail;
  return typeof detail === "string" ? detail : undefined;
}

/** Language tags only, such as `es` or `zh-TW`: pages and saved files supply these. */
export function isLanguageTag(value: unknown): value is string {
  return typeof value === "string" && value.length <= 35 && LANGUAGE_TAG.test(value);
}

/** The language chosen in the app beats the system's; one the desktop has no catalog for is English. */
export function resolveDesktopLocale(
  reported: string | null,
  systemLanguage: string | undefined,
): DesktopLocale {
  return matchUiLocale(reported ?? systemLanguage, desktopCatalogTags);
}

const localeListeners = new Set<() => void>();

/** Subscribes to desktop language changes triggered by `desktop.locale.set`. */
export function onDesktopLocaleChange(listener: () => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

/** Before any server page loads: the last language the app reported, else the system's. */
export function startDesktopLocale(
  saved: string | null,
  systemLanguage: string | undefined,
): DesktopLocale {
  localeListeners.clear();
  reportedLocale = isLanguageTag(saved) ? saved : null;
  writtenLocale = reportedLocale;
  activateLocale(resolveDesktopLocale(reportedLocale, systemLanguage));
  return activeLocale;
}

/**
 * `desktop.locale.set`: the app window's own page reports the language the person chose there.
 * It is saved for the next launch, and `onChange` runs when the desktop's language changes with it.
 */
export function createLocaleHandler(save: (locale: string) => Promise<void>, onChange: () => void) {
  return (_event: unknown, locale: unknown): Promise<void> => {
    if (!isLanguageTag(locale)) return Promise.resolve();
    reportedLocale = locale;
    const previous = activeLocale;
    activateLocale(resolveDesktopLocale(locale, undefined));
    if (activeLocale !== previous) {
      onChange();
      for (const listener of localeListeners) listener();
    }
    // One write at a time, and only of the latest report not on disk yet: a relaunch reads the
    // last language reported, and the next report retries a failed write.
    saving = saving
      .then(async () => {
        const wanted = reportedLocale;
        if (wanted === null || wanted === writtenLocale) return;
        await save(wanted);
        writtenLocale = wanted;
      })
      .catch(() => undefined);
    return saving;
  };
}
