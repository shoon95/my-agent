import { previewLine, redactSecrets, row, say } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { RunContext } from "../runs/assembly/run-context.js";
import { savedRoutine } from "../runs/tools/run-review-context.js";
import type { ToolRequest } from "../runs/tools/run-tool-request.js";
import { prepareScheduleUpdateApproval } from "../runs/tools/run-tool-request.js";
import { cardName } from "../tools/fleet/fleet-fields.js";
import { skillReadFromTool } from "../tools/skill-tools.js";
import type { FleetCardSummary } from "./approval-ask.js";

/** Calls whose arguments may name what they change by an id alone, which no person would know. */
export const asksByName = (name: string) =>
  name === "schedule_update" || name === "schedule_cancel" || name === "skill_delete";

/** Puts the saved name of what the call changes on its card. */
export async function prepareNamedApproval(ctx: RunContext, request: ToolRequest) {
  if (request.name === "schedule_update") return prepareScheduleUpdateApproval(ctx, request);
  request.fleetSummary = await deletionSummary(ctx, request.name, request.args);
}

/** A deletion's card with the name of what goes, where its call gives only an id. */
export async function deletionSummary(
  ctx: RunContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<FleetCardSummary | undefined> {
  const { deps, run, secrets } = ctx;
  const skillId = typeof args.skillId === "string" ? args.skillId.trim() : "";
  const found =
    toolName === "schedule_cancel"
      ? await savedRoutine(ctx, toolName, args)
      : skillId
        ? await bestEffort(
            "approval_card.skill_name",
            skillReadFromTool(
              deps.prisma,
              { spaceId: run.spaceId, userId: run.userId },
              { skillId },
            ),
          )
        : undefined;
  const name = found && "name" in found ? found.name : undefined;
  if (typeof name !== "string" || !name) return undefined;
  const kind = say(toolName === "schedule_cancel" ? "routine" : "skill");
  return {
    title: say("delete", previewLine(cardName(redactSecrets(name, secrets)))),
    lines: [say("forGood"), row(say("kind"), kind)],
  };
}
