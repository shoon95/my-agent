import type { CronPreset } from "@rakazo/core";
import { cronFromPreset, presetFromCron } from "@rakazo/core";

/** 매주 또는 매달 하루를 고른 일정. 요일은 0이 일요일이고, 날짜는 1부터 센다. */
export type ScheduleDay = { freq: "Every week" | "Every month"; day: number; time: string };

/** 사람이 반복 규칙을 직접 쓰는 중이면 `written`이고, 그동안은 규칙이 하루를 뜻해도 규칙으로 보여 준다. */
export type EditedPreset = CronPreset & { written?: boolean };

/** 긴 달에만 있는 날을 고르면 다른 달을 건너뛰므로 모든 달에 있는 날까지만 보여 준다. */
export const MONTH_DAYS = Array.from({ length: 28 }, (_, index) => index + 1);

/**
 * 하루를 고른 일정이면 그날과 시각. 월요일과 1일이 아닌 날은 공용 형식에 이름이 없어 반복 규칙으로
 * 저장되므로, 사람이 규칙을 읽지 않아도 되게 여기서 다시 읽는다.
 */
export function scheduleDay(preset: EditedPreset): ScheduleDay | null {
  if (preset.freq === "Every week" || preset.freq === "Every month")
    return { freq: preset.freq, day: 1, time: preset.time };
  if (preset.freq !== "Advanced" || preset.written) return null;
  const parts = /^(\d+) (\d+) (\*|\d+) \* (\*|\d)$/.exec(preset.cron.trim());
  if (!parts) return null;
  const [, minute, hour, monthDay, weekday] = parts;
  if ((monthDay === "*") === (weekday === "*")) return null;
  const daily = presetFromCron(`${minute} ${hour} * * *`);
  const day = Number(monthDay === "*" ? weekday : monthDay);
  if (daily.freq !== "Every day" || (monthDay === "*" ? day > 6 : day < 1 || day > 31)) return null;
  return { freq: monthDay === "*" ? "Every week" : "Every month", day, time: daily.time };
}

/** 그날과 시각으로 맞춘 일정. */
export function withScheduleDay(
  preset: EditedPreset,
  { freq, day, time }: ScheduleDay,
): EditedPreset {
  if (day === 1) return { ...preset, freq, time };
  const [minute, hour] = cronFromPreset({ freq: "Every day", time }).split(" ");
  const cron =
    freq === "Every week" ? `${minute} ${hour} * * ${day}` : `${minute} ${hour} ${day} * *`;
  return { ...preset, freq: "Advanced", time, cron };
}
