import type { CalendarResponse } from "@rakazo/contracts";
import { ClockOperation, NATIVE_DEVICE_WRITES } from "@rakazo/contracts";
import { calendarWriteKey } from "../personal-calendar/calendar-write-key.js";
import { nativeWriteReceipt, requestNativeCalendar } from "../personal-calendar/native-calendar.js";
import type { ToolHandler } from "../runs/tools/run-tool-gate.js";
import { clockOutcome } from "./clock.prompt.js";

/** The alarms and timers being asked for now. The same one asked for meanwhile sends nothing. */
const asking = new Set<string>();

export const clockTool: ToolHandler = async (ctx, call) => {
  const parsed = ClockOperation.safeParse({ action: call.name, input: call.args });
  if (!parsed.success)
    return call.finish({ error: parsed.error.issues[0]?.message ?? "Invalid clock request." });
  const operation = parsed.data;
  // Nothing can look an alarm up, so asking again in this run must find the first request, also
  // when a message from another device or person has since closed this run to new ones.
  const key = calendarWriteKey(ctx.run.id, operation);
  const earlier = await nativeWriteReceipt(ctx.deps, ctx.run, key, ctx.context.signal);
  if (earlier?.status === "ok" || earlier?.status === "uncertain")
    return call.finish(clockOutcome(operation, earlier, true));
  if (await ctx.trust.receivedOutsideMessage())
    return call.finish(clockOutcome(operation, { status: "unavailable" }));
  // One that surely set nothing may be asked for again, such as once the owner opens the app.
  await ctx.deps.prisma.nativeCalendarRequest.deleteMany({
    where: earlier
      ? { id: key, status: "finished" }
      : { id: key, status: "pending", expiresAt: { lte: new Date() } },
  });
  const repeated = NATIVE_DEVICE_WRITES.has(operation.action) && asking.has(key);
  asking.add(key);
  let result: CalendarResponse;
  try {
    result = await requestNativeCalendar(
      ctx.deps,
      ctx.run,
      { owner: ctx.workerId, fence: ctx.fence },
      operation,
      ctx.context.signal,
      key,
    );
  } finally {
    asking.delete(key);
  }
  return call.finish(clockOutcome(operation, result, repeated));
};
