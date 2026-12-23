import {
  calendarOperationSource,
  isCalendarOperation,
  isClockOperation,
  NATIVE_DEVICE_WRITES,
  NativeDeviceOperation,
} from "@rakazo/contracts";
import { clockOutcome } from "../personal-clock/clock.prompt.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { calendarWriteKey } from "./calendar-write-key.js";
import { nativeWriteReceipt } from "./native-calendar.js";
import { calendarAnswer } from "./run-calendar-tool.js";
import { macAppOutcome } from "./run-mac-app-tool.js";

export async function recoverNativeWrite(ctx: RunContext, call: ToolCall) {
  const parsed = NativeDeviceOperation.safeParse({ action: call.name, input: call.args });
  if (!parsed.success || !NATIVE_DEVICE_WRITES.has(parsed.data.action)) return;
  const operation = parsed.data;
  const calendar = isCalendarOperation(operation);
  if (calendar && calendarOperationSource(operation) !== "device") return;
  const clock = isClockOperation(operation);
  // The key each tool saved its request under. A clock request uses one key however often it is asked.
  const key = clock ? calendarWriteKey(ctx.run.id, operation) : call.effectKey;
  const receipt = await nativeWriteReceipt(ctx.deps, ctx.run, key, ctx.context.signal, clock);
  if (!receipt) return;
  if (clock) return clockOutcome(operation, receipt);
  return calendar ? calendarAnswer(receipt) : macAppOutcome(ctx, operation, receipt);
}
