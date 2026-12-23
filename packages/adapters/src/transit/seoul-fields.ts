import { sliceWellFormed } from "@rakazo/core";

export const KOREA_OFFSET_MS = 9 * 60 * 60 * 1000;
const MAX_TEXT = 60;
/** 이보다 앞선 자료 시각은 이 서버의 시계가 늦은 것이라 나이를 셈할 수 없다. */
const CLOCK_SKEW_SECONDS = 60;

/** 서울시 응답의 한 칸. 비었거나 글이 아니면 없는 것으로 본다. */
export function fieldText(row: Record<string, unknown>, key: string): string | undefined {
  const value = row[key];
  return (typeof value === "string" && sliceWellFormed(value.trim(), MAX_TEXT)) || undefined;
}

/** `2026-12-23 19:38:30`처럼 시간대 없이 적힌 서울 시각. */
export function seoulTime(value: string | undefined): number | undefined {
  const [, day, time] = value?.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/) ?? [];
  return Date.parse(`${day}T${time}+09:00`) || undefined;
}

export const seoulClock = (at: number) =>
  new Date(at + KOREA_OFFSET_MS).toISOString().slice(11, 19);

/** 자료가 만들어진 지 몇 초인지. 알 수 없으면 비운다. */
export function reportAge(reportedAt: number | undefined): number | undefined {
  if (reportedAt === undefined) return undefined;
  const age = Math.round((Date.now() - reportedAt) / 1000);
  return age < -CLOCK_SKEW_SECONDS ? undefined : Math.max(0, age);
}
