import { bestEffort } from "@rakazo/logging";
import { settleUncertainEffect } from "../../approvals/approval-effect.js";
import { resumeDeviceInvocation } from "../../devices/execution/device-invocations.js";
import { PHONE_APP_USAGE_TOOL } from "../../devices/tools/phone-app-usage.tool-definition.js";
import { recoverNativeWrite } from "../../personal-calendar/recover-native-write.js";
import type { RunContext } from "../assembly/run-context.js";
import { completeEffect } from "../lifecycle/run-effects.js";
import type { ToolCall } from "./run-tool-gate.js";
import { callMediaTool } from "./run-tools-files.js";
import { callPaidService } from "./run-tools-integrations.js";

/** Ends an action that may or may not have happened: its known result if one can be found. */
export async function settleToolUncertainty(
  ctx: RunContext,
  call: ToolCall,
  effectId: string,
  toolName: string,
) {
  const native = await recoverNativeWrite(ctx, call);
  if (native && (await completeEffect(ctx.deps.prisma, effectId, "executing", native)))
    return native;
  if (call.name === "generate_image" || call.name === "generate_video") {
    const recovered = await callMediaTool(ctx, call, true);
    if (
      recovered !== undefined &&
      (await completeEffect(ctx.deps.prisma, effectId, "executing", recovered))
    )
      return recovered;
  }
  if (call.name === PHONE_APP_USAGE_TOOL) {
    // The phone's answer or the expiry settles the effect; a restarted run waits for it.
    const recovered = await resumeDeviceInvocation(ctx.deps, effectId, ctx.context.signal);
    if (recovered !== undefined) return recovered;
  }
  if (call.name === "service_call") {
    const recovered = await bestEffort("look up a paid call", callPaidService(ctx, call));
    // Only an answer the provider settled carries a cost; anything else stays uncertain.
    if (
      recovered &&
      "cost_usd" in recovered &&
      (await completeEffect(ctx.deps.prisma, effectId, "executing", recovered))
    )
      return recovered;
  }
  return settleUncertainEffect(ctx.deps.prisma, effectId, toolName, call.args);
}
