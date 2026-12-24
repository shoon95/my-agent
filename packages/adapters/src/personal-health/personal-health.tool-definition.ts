import type { ConnectorTool } from "@rakazo/adapter-kit";
import { HealthActions } from "@rakazo/contracts";
import * as z from "zod";

/** Its answer reaches the model once and is saved nowhere. */
export const READ_PHONE_HEALTH = "read_phone_health";

export const personalHealthTools: ConnectorTool[] = [
  {
    name: READ_PHONE_HEALTH,
    description:
      "Read how many steps the owner took and how long they slept, day by day, from the health records on the Android phone they are chatting from, once they allow it there. Days are in the phone's time zone, oldest first. The last one is today, which is not over. Sleep belongs to the day the owner woke up. Null means the phone has no record of that day, not zero. State the numbers, the period and the days without a record as they are. Do not diagnose or suggest treatment. Read again whenever you need it, and save it only when the owner asks.",
    inputSchema: z.toJSONSchema(HealthActions.read_phone_health, { io: "input" }),
    readOnly: true,
  },
];
