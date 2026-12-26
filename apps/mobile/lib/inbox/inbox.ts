import { t } from "@lingui/core/macro";
import { formatShortHistoryDate, snoozeWakeDay } from "@rakazo/core";
import type { ChatPreview } from "@rakazo/i18n/approval-card";
import { chatPreview as previewOn } from "@rakazo/i18n/approval-card";
import { dateLocaleForUi } from "../i18n/i18n";
import { previewSnippet } from "../messages/preview";

const DAY_MS = 86_400_000;
/** 목록 한 줄에 보이는 마지막 말의 낱말 수. 낭독기는 이만큼을 다 읽는다. */
const SNIPPET_WORDS = 40;

// Lowercase then compose, so "é" typed as one character or as "e" plus an accent compare equal.
function searchKey(text: string): string {
  return text.toLowerCase().normalize("NFC");
}

/** A chat's last message for a list, in the app's language and on the phone's clock. */
export function chatPreview(chat: ChatPreview): string {
  return previewOn(chat, dateLocaleForUi());
}

/** 목록 한 줄에 보이는 마지막 말. 카드의 물음은 이미 다듬은 글이라 마크다운으로 다시 읽지 않는다. */
export function chatSnippet(chat: ChatPreview): string {
  if (!chat.previewCard) return previewSnippet(chat.preview, SNIPPET_WORDS);
  return chatPreview(chat).split(" ").slice(0, SNIPPET_WORDS).join(" ");
}

export function filterBots<T extends ChatPreview & { name: string }>(
  bots: T[],
  query: string,
): T[] {
  const needle = searchKey(query.trim());
  if (!needle) return bots;
  return bots.filter((bot) => searchKey(`${bot.name} ${chatPreview(bot)}`).includes(needle));
}

export function formatThreadTime(iso: string, now = new Date(), locale = dateLocaleForUi()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfThatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfThatDay) / DAY_MS);

  if (dayDiff <= 0) {
    return clockTime(date, locale);
  }
  if (dayDiff === 1) {
    return t`Yesterday`;
  }
  if (dayDiff < 7) {
    return date.toLocaleDateString(locale, { weekday: "long" });
  }
  return formatShortHistoryDate(date, now, locale);
}

/** When a snoozed chat wakes: the time today, the weekday within a week, or the date. */
export function formatSnoozeWake(iso: string, now = new Date(), locale = dateLocaleForUi()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = clockTime(date, locale);
  const day = snoozeWakeDay(date, now);
  return day ? `${date.toLocaleDateString(locale, day)} ${time}` : time;
}

function clockTime(date: Date, locale: string) {
  return date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}
