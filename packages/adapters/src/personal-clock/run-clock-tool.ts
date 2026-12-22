import { ClockOperation } from "@rakazo/contracts";
import { calendarWriteKey } from "../personal-calendar/calendar-write-key.js";
import { nativeWriteReceipt, requestNativeCalendar } from "../personal-calendar/native-calendar.js";
import type { ToolHandler } from "../runs/tools/run-tool-gate.js";
import { clockOutcome } from "./clock.prompt.js";

export const clockTool: ToolHandler = async (ctx, call) => {
  const parsed = ClockOperation.safeParse({ action: call.name, input: call.args });
  if (!parsed.success)
    return call.finish({ error: parsed.error.issues[0]?.message ?? "Invalid clock request." });
  const operation = parsed.data;
  // Nothing can look an alarm up, so asking again in this run must find the first request, also
  // when a message from another device or person has since closed this run to new ones.
  const key = calendarWriteKey(ctx.run.id, operation);
  const earlier = await nativeWriteReceipt(ctx.deps, ctx.run, key, ctx.context.signal, true);
  if (earlier?.status === "ok" || earlier?.status === "uncertain")
    return call.finish(clockOutcome(operation, earlier, true));
  if (await ctx.trust.receivedOutsideMessage())
    return call.finish(clockOutcome(operation, { status: "unavailable" }));
  let repeated = false;
  const result = await requestNativeCalendar(
    ctx.deps,
    ctx.run,
    { owner: ctx.workerId, fence: ctx.fence },
    operation,
    ctx.context.signal,
    key,
    () => {
      repeated = true;
    },
  );
  return call.finish(clockOutcome(operation, result, repeated));
};
