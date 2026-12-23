import type { ConnectorTool } from "@rakazo/adapter-kit";
import { ClockActions } from "@rakazo/contracts";
import * as z from "zod";

const descriptions: Record<keyof typeof ClockActions, string> = {
  set_phone_alarm:
    "Set an alarm in the clock app of the owner's Android phone, at a time on that phone. An alarm that rings once needs date, the day it should ring, and can only be for the next 24 hours: use a calendar event for a later one. For days of the week, pass repeat instead of date. The same alarm is set only once per turn.",
  start_phone_timer:
    "Start a countdown timer in the clock app of the owner's Android phone, up to 24 hours. The same timer starts only once per turn; to start another of the same length, give it a different label.",
  open_phone_clock:
    "Open the alarms or timers in the clock app of the owner's Android phone, for them to check, change or delete one. You cannot see, change or delete them yourself.",
};

export const personalClockTools: ConnectorTool[] = Object.entries(ClockActions).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof ClockActions],
    inputSchema: z.toJSONSchema(schema, { io: "input" }),
    readOnly: false,
  }),
);
