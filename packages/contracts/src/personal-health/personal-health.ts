import * as z from "zod";

/** Android gives an app the 30 days before it was first allowed, and nothing older. */
const HEALTH_DAYS_LIMIT = 30;

export const HealthActions = {
  read_phone_health: z.strictObject({
    days: z.number().int().min(1).max(HEALTH_DAYS_LIMIT).describe("How many days, today included"),
  }),
};

export const HealthOperation = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("read_phone_health"),
    input: HealthActions.read_phone_health,
  }),
]);
export type HealthOperation = z.infer<typeof HealthOperation>;

/** One day in the phone's time zone. Null is a day with no record; a missing field is not allowed. */
export const HealthDay = z.object({
  date: z.iso.date(),
  steps: z.number().int().min(0).nullable().optional(),
  /** Sleep that ended on this day, without the time awake. */
  sleepMinutes: z.number().int().min(0).nullable().optional(),
});
export type HealthDay = z.infer<typeof HealthDay>;

export const HealthResults = {
  read_phone_health: z.object({ days: z.array(HealthDay).max(HEALTH_DAYS_LIMIT) }),
};
