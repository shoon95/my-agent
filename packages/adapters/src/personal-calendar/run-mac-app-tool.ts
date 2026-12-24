import type { CalendarResponse, HealthDay, LocationFix } from "@rakazo/contracts";
import {
  HealthResults,
  isCalendarOperation,
  LocationResults,
  NativeDeviceOperation,
} from "@rakazo/contracts";
import { locationSecrets } from "@rakazo/core";
import { uncertainEffectResult } from "../approvals/approval-effect.js";
import { redactConnectorPayload } from "../integrations/connector-safety.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { addRunSecrets } from "../runs/assembly/run-context.js";
import { ownAnswer } from "../runs/tools/own-work-results.js";
import type { ToolCall, ToolHandler } from "../runs/tools/run-tool-gate.js";
import {
  EARLIER_LOCATION,
  HEALTH_NOT_KEPT,
  HEALTH_PART_REFUSED,
  macAppFailure,
} from "./mac-app.prompt.js";
import { requestNativeCalendar } from "./native-calendar.js";

export const macAppTool: ToolHandler = async (ctx, call) => {
  const parsed = NativeDeviceOperation.safeParse({ action: call.name, input: call.args });
  if (!parsed.success || isCalendarOperation(parsed.data))
    return call.finish({ error: "Invalid device request." });
  const operation = parsed.data;
  const result = (await ctx.trust.receivedOutsideMessage())
    ? { status: "unavailable" as const }
    : await requestNativeCalendar(
        ctx.deps,
        ctx.run,
        { owner: ctx.workerId, fence: ctx.fence },
        operation,
        ctx.context.signal,
        // Separately approved writes can have identical inputs.
        call.effectKey,
      );
  if (result.status === "ok" && operation.action === "read_phone_health") {
    ctx.state.readHealth = true;
    return healthAnswer(call, HealthResults.read_phone_health.parse(result.data).days);
  }
  if (result.status !== "ok" || operation.action !== "get_current_location")
    return call.finish(macAppOutcome(ctx, operation, result));
  const answer = shareLocation(ctx, LocationResults.get_current_location.parse(result.data));
  const stored = await call.persistEffectResult(redactConnectorPayload(answer, ctx.secrets));
  return stored ? answer : uncertainEffectResult(call.name, call.args);
};

/** The model sees the position for this run; what the run stores and shows has it redacted. */
export function shareLocation(ctx: RunContext, fix: LocationFix) {
  const answer = locationAnswer(fix);
  const coordinates = locationSecrets(answer.latitude, answer.longitude);
  ctx.state.position = { latitude: fix.latitude, longitude: fix.longitude };
  ctx.state.locationSecrets ??= [];
  ctx.state.locationSecrets.push(...coordinates);
  addRunSecrets(ctx, coordinates);
  return answer;
}

export function locationAnswer({ ageSeconds, ...fix }: LocationFix) {
  const minutesAgo = Math.floor((ageSeconds ?? 0) / 60);
  return {
    status: "ok",
    latitude: fix.latitude.toFixed(3),
    longitude: fix.longitude.toFixed(3),
    ...(fix.accuracyMeters === undefined ? {} : { accuracyMeters: Math.round(fix.accuracyMeters) }),
    ...(ageSeconds === undefined ? { capturedAt: fix.capturedAt } : {}),
    ...(minutesAgo > 1 ? { minutesAgo, note: EARLIER_LOCATION } : {}),
  };
}

/** Only the model gets the days, with what the owner did not allow; the run stores none of them. */
export async function healthAnswer(call: ToolCall, days: HealthDay[]) {
  if (!(await call.persistEffectResult({ status: "ok", note: HEALTH_NOT_KEPT })))
    return uncertainEffectResult(call.name, call.args);
  const notAllowed = (["steps", "sleepMinutes"] as const).filter((part) => !(part in days[0]!));
  return {
    status: "ok",
    days,
    ...(notAllowed.length ? { notAllowed, note: HEALTH_PART_REFUSED } : {}),
  };
}

export function macAppOutcome(
  ctx: RunContext,
  operation: NativeDeviceOperation,
  result: CalendarResponse,
) {
  if (result.status !== "ok")
    return ownAnswer({
      status: result.status,
      error: macAppFailure(operation, result.status, result.detail),
    });
  return { untrusted: true, status: "ok", data: redactConnectorPayload(result.data, ctx.secrets) };
}
