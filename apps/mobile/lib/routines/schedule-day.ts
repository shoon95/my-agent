import type { CronLabels, CronPreset } from "@rakazo/core";
import { cronFromPreset, cronWeekdays, formatCron, presetFromCron } from "@rakazo/core";

/** 매주 요일을, 또는 매달 하루를 고른 일정. 요일은 0이 일요일이고 하나 이상이다. 날짜는 1부터 센다. */
export type ScheduleDay =
  | { freq: "Every week"; days: readonly number[]; time: string }
  | { freq: "Every month"; day: number; time: string };

/** 사람이 반복 규칙을 직접 쓰는 중이면 `written`이고, 그동안은 고른 요일로 읽히는 규칙도 규칙으로 보여 준다. */
export type EditedPreset = CronPreset & { written?: boolean };

/** 월요일부터 센 요일. */
export const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 0];

/** 긴 달에만 있는 날을 고르면 다른 달을 건너뛰므로 모든 달에 있는 날까지만 보여 준다. */
export const MONTH_DAYS = Array.from({ length: 28 }, (_, index) => index + 1);

/**
 * 요일이나 날짜를 고른 일정이면 그날과 시각. 월요일과 1일이 아닌 날은 공용 형식에 이름이 없어 반복
 * 규칙으로 저장되므로, 사람이 규칙을 읽지 않아도 되게 여기서 다시 읽는다.
 */
export function scheduleDay(preset: EditedPreset): ScheduleDay | null {
  if (preset.freq === "Every week") return { freq: preset.freq, days: [1], time: preset.time };
  if (preset.freq === "Every month") return { freq: preset.freq, day: 1, time: preset.time };
  if (preset.freq !== "Advanced" || preset.written) return null;
  const parts = /^(\d+)\s+(\d+)\s+(\*|\d+)\s+\*\s+(\S+)$/.exec(preset.cron.trim());
  if (!parts) return null;
  const [, minute, hour, monthDay = "", weekday = ""] = parts;
  if ((monthDay === "*") === (weekday === "*")) return null;
  const daily = presetFromCron(`${minute} ${hour} * * *`);
  if (daily.freq !== "Every day") return null;
  if (monthDay === "*") {
    const days = cronWeekdays(weekday);
    return days && { freq: "Every week", days: [...days], time: daily.time };
  }
  const day = Number(monthDay);
  return day < 1 || day > 31 ? null : { freq: "Every month", day, time: daily.time };
}

/** 그날과 시각으로 맞춘 일정. */
export function withScheduleDay(preset: EditedPreset, picked: ScheduleDay): EditedPreset {
  const { freq, time } = picked;
  const days = picked.freq === "Every week" ? [...picked.days].sort() : [picked.day];
  if (days.length === 1 && days[0] === 1) return { ...preset, freq, time };
  const [minute, hour] = cronFromPreset({ freq: "Every day", time }).split(" ");
  const cron =
    freq === "Every week" ? `${minute} ${hour} * * ${days}` : `${minute} ${hour} ${days} * *`;
  return { ...preset, freq: "Advanced", time, cron };
}

/** 요일 하나를 켜거나 끈 것. 마지막 하나는 끄지 않는다. */
export function toggledDays(days: readonly number[], day: number): readonly number[] {
  if (!days.includes(day)) return [...days, day];
  return days.length === 1 ? days : days.filter((other) => other !== day);
}

/** 반복 규칙을 읽을 수 있는 말로 옮긴 것. 옮길 말이 없으면 null. */
export function scheduleWords(cron: string, labels: CronLabels): string | null {
  const unnamed = "\0";
  const words = formatCron(cron, { ...labels, cron: unnamed });
  return words.startsWith(unnamed) ? null : words;
}
