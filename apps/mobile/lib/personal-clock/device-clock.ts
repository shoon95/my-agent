import type { CalendarResponse, ClockOperation } from "@rakazo/contracts";
import { CLOCK_WEEKDAYS } from "@rakazo/contracts";
import { requireOptionalNativeModule } from "expo-modules-core";

type Started = "sent" | "missing" | "hidden";
type RakazoClockNative = {
  /** `days` are `java.util.Calendar` weekdays: Sunday is 1. */
  setAlarm(hour: number, minutes: number, days: number[], label: string | null): Promise<Started>;
  startTimer(seconds: number, label: string | null): Promise<Started>;
  show(tab: "alarms" | "timers"): Promise<Started>;
};

type Alarm = Extract<ClockOperation, { action: "set_phone_alarm" }>["input"];

const pad = (value: number) => String(value).padStart(2, "0");
const dateText = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const timeText = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`;

/** When the alarm first rings. A time that daylight saving skips that day rings an hour later. */
function firstRing({ repeat }: Alarm, now: Date, hour: number, minutes: number) {
  for (let ahead = 0; ; ahead += 1) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead, hour, minutes);
    const weekday = CLOCK_WEEKDAYS[at.getDay()]!;
    if (at <= now || (repeat && !repeat.includes(weekday))) continue;
    const date = dateText(at);
    const day = ahead === 0 ? "today" : ahead === 1 ? "tomorrow" : weekday;
    return { date, ringsAt: `${date}T${timeText(at)}`, day };
  }
}

export async function runDeviceClock(operation: ClockOperation): Promise<CalendarResponse> {
  const clock = requireOptionalNativeModule<RakazoClockNative>("RakazoClock");
  if (!clock) return { status: "unavailable" };
  let started: Started;
  let data = {};
  if (operation.action === "set_phone_alarm") {
    const { time, date, repeat = [], label = null } = operation.input;
    const [hour, minutes] = time.split(":").map(Number) as [number, number];
    const now = new Date();
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    const { date: ringDate, ...ring } = firstRing(operation.input, now, hour, minutes);
    // The clock takes no date, so on any other day it would ring wrong.
    if (date && date !== ringDate)
      return { status: "unsupported", detail: `${dateText(now)}T${timeText(now)} ${timeZone}` };
    data = { ...ring, timeZone };
    const days = repeat.map((day) => CLOCK_WEEKDAYS.indexOf(day) + 1);
    started = await clock.setAlarm(hour, minutes, days, label);
  } else if (operation.action === "start_phone_timer") {
    const { seconds, label = null } = operation.input;
    data = { seconds };
    started = await clock.startTimer(seconds, label);
  } else started = await clock.show(operation.input.tab);
  if (started === "sent") return { status: "ok", data };
  return { status: started === "missing" ? "denied" : "unavailable" };
}
