import { z } from "zod";
import type { BackgroundJob } from "../background-jobs.js";

export const takeoverReturnSchema = z.object({
  runId: z.string().min(1),
  waitingSince: z.string().datetime({ offset: true }),
  computerId: z.string().min(1),
  /** Tells this closing of the screen from an earlier one: opening it again moves the fence on. */
  controlFence: z.number().int(),
});
export type TakeoverReturn = z.infer<typeof takeoverReturnSchema>;

/** Keyed to the run, so opening and closing the screen again moves the one pending check. */
export function takeoverReturnedJob(payload: TakeoverReturn, availableAt: Date): BackgroundJob {
  return {
    name: "takeover.returned",
    payload,
    availableAt,
    replaceKey: `takeover.returned:${payload.runId}`,
  };
}
