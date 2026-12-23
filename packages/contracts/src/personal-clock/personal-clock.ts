import * as z from "zod";

/** In the order of `Date.getDay()`. */
export const CLOCK_WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

const label = z.string().trim().min(1).max(100).optional();

export const ClockActions = {
  /** Wall-clock time where the phone is. A clock app has no date, so `date` only checks the day. */
  set_phone_alarm: z
    .strictObject({
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM."),
      date: z.iso.date().optional(),
      repeat: z
        .array(z.enum(CLOCK_WEEKDAYS))
        .min(1)
        .max(7)
        // One order, so the same alarm asked for twice is recognized.
        .overwrite((days) => CLOCK_WEEKDAYS.filter((day) => days.includes(day)))
        .optional(),
      label,
    })
    .refine(
      ({ date, repeat }) => !date !== !repeat,
      "Pass date, the day the alarm should ring, or repeat for days of the week, not both.",
    ),
  start_phone_timer: z.strictObject({ seconds: z.number().int().min(1).max(86_400), label }),
  open_phone_clock: z.strictObject({ tab: z.enum(["alarms", "timers"]) }),
};

export const ClockOperation = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("set_phone_alarm"),
    input: ClockActions.set_phone_alarm,
  }),
  z.strictObject({
    action: z.literal("start_phone_timer"),
    input: ClockActions.start_phone_timer,
  }),
  z.strictObject({
    action: z.literal("open_phone_clock"),
    input: ClockActions.open_phone_clock,
  }),
]);
export type ClockOperation = z.infer<typeof ClockOperation>;

/** What the phone handed to its clock app. Android never says whether the clock saved it. */
export const ClockResults = {
  set_phone_alarm: z.object({
    ringsAt: z.iso.datetime({ local: true }),
    day: z.enum(["today", "tomorrow", ...CLOCK_WEEKDAYS]),
    timeZone: z.string().max(100),
  }),
  start_phone_timer: z.object({ seconds: z.number().int() }),
  open_phone_clock: z.object({}),
};
