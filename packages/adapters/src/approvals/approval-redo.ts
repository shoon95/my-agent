import { APPROVAL_REDO_NONCE_PREFIX } from "@rakazo/contracts";
import { approvalCardExpires } from "@rakazo/core";
import { redactConnectorPayload } from "../integrations/connector-safety.js";
import type { RunSource } from "../runs/assembly/run-context.js";
import type { RunHold } from "../runs/lifecycle/run-attempt.js";
import { approvalRedoNote, MISSING_REDO_NOTE } from "./approval-redo.prompt.js";

const MAX_QUOTED_CHARS = 20_000;
/** No tool's name: a run whose request is gone gets the limits and no action of its own. */
const MISSING_ACTION = "expired_request";

/**
 * The trigger whose limits a run follows. Asking for an expired approval again vouches for that one
 * action, not for the text that first asked for it, which may be anyone's: the run gets a webhook's.
 */
export function limitsTrigger(trigger: string, redoneAction: string | undefined): string {
  return redoneAction ? "webhook" : trigger;
}

/** Nobody watching this run asked for its changes to bots and settings, so they wait for the owner. */
export function changesUnattended(
  run: { trigger: string },
  source: Pick<RunSource, "ownerStartedRun" | "redoneAction">,
): boolean {
  return (
    Boolean(source.redoneAction) || (!source.ownerStartedRun && approvalCardExpires(run.trigger))
  );
}

/**
 * What a run started from an expired approval card is asked to do again. Read from the message
 * that started it, so a retry of that run reads it too.
 */
export async function loadApprovalRedo(
  { deps, run, secrets }: Pick<RunHold, "deps" | "run" | "secrets">,
  sourceClientNonce: string | null | undefined,
): Promise<{ action: string; limits: string; note: string; quoted: string } | undefined> {
  if (!sourceClientNonce?.startsWith(APPROVAL_REDO_NONCE_PREFIX)) return undefined;
  const effect = await deps.prisma.externalEffect.findFirst({
    where: {
      id: sourceClientNonce.slice(APPROVAL_REDO_NONCE_PREFIX.length),
      spaceId: run.spaceId,
      status: "denied",
      result: { path: ["expired"], equals: true },
      run: { userId: run.userId, threadId: run.threadId },
    },
    select: { kind: true, request: true, run: { select: { task: { select: { prompt: true } } } } },
  });
  if (!effect) {
    const limits = limitsTrigger(run.trigger, MISSING_ACTION);
    return { action: MISSING_ACTION, limits, note: MISSING_REDO_NOTE, quoted: "" };
  }
  // Before it is JSON: a secret with a quote or a backslash reads differently there.
  const [request, task] = [effect.request, effect.run.task.prompt].map((value) =>
    redactConnectorPayload(value, secrets),
  );
  const quoted = JSON.stringify({
    tool: effect.kind,
    arguments: JSON.stringify(request).slice(0, MAX_QUOTED_CHARS),
    task: String(task).slice(0, MAX_QUOTED_CHARS),
  })
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  const limits = limitsTrigger(run.trigger, effect.kind);
  return { action: effect.kind, limits, note: approvalRedoNote(quoted), quoted };
}
