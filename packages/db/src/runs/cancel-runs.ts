import {
  approvalEffectStatusSources,
  BACKGROUND_HELPER_TRIGGER,
  MEDIA_JOB_KIND,
  ONCE_ROUTINE_CRON,
  runStatusSources,
  USER_COMPUTER_SCREEN_TOOLS,
} from "@rakazo/core";
import { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { clearEndedRunState } from "./run-secrets.js";

/**
 * The caller selects authorized runs and owns the surrounding transaction and cleanup. Returns
 * the runs this cancelled: one that finished after the caller's read keeps its outcome.
 */
export async function cancelRunsInTransaction<
  Run extends { id: string; taskId: string; userId: string; spaceId: string },
>(
  tx: Pick<
    Prisma.TransactionClient,
    "run" | "attempt" | "task" | "externalEffect" | "secret" | "message"
  >,
  runs: ReadonlyArray<Run>,
  cancelledAt: Date,
): Promise<Run[]> {
  if (runs.length === 0) return [];
  const cancelledIds = new Set(
    (
      await tx.run.updateManyAndReturn({
        where: { id: { in: runs.map((run) => run.id) }, status: runStatusSources("cancelled") },
        data: {
          status: "cancelled",
          completedAt: cancelledAt,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        select: { id: true },
      })
    ).map((run) => run.id),
  );
  const cancelled = runs.filter((run) => cancelledIds.has(run.id));
  if (cancelled.length === 0) return [];
  const runIds = cancelled.map((run) => run.id);
  await clearEndedRunState(tx, runIds);
  await tx.attempt.updateMany({
    where: { runId: { in: runIds }, status: "running" },
    data: { status: "cancelled", finishedAt: cancelledAt },
  });
  await tx.task.updateMany({
    where: { id: { in: cancelled.map((run) => run.taskId) } },
    data: { status: "cancelled" },
  });
  return cancelled;
}

/** Work in a conversation, including delegates whose execution history lives elsewhere. */
export function conversationRunsWhere(threadId: string): Prisma.RunWhereInput {
  return {
    OR: [{ threadId }, { trigger: BACKGROUND_HELPER_TRIGGER, sourceMessage: { threadId } }],
  };
}

/** Clearing messages also deletes the side chats anchored to them and cancels their helpers. */
export async function runsForChatClear(
  tx: Prisma.TransactionClient,
  input: { threadId: string; spaceId: string },
) {
  const sideChats = await tx.thread.findMany({
    where: { sideChatOfMessage: { threadId: input.threadId } },
    select: { id: true },
  });
  const threadIds = [input.threadId, ...sideChats.map(({ id }) => id)];
  const activeRuns = await tx.run.findMany({
    where: {
      spaceId: input.spaceId,
      OR: threadIds.flatMap((id) => conversationRunsWhere(id).OR ?? []),
      status: { in: ["queued", "leased", "running", "waiting_input", "waiting_takeover"] },
    },
    select: { id: true, taskId: true, userId: true, spaceId: true },
  });
  return { threadIds, activeRuns };
}

/**
 * How long a failed scheduled run may still need its text. retryRoutineRun reads it once, twelve
 * minutes after the failure or when the provider's limit resets, and isTransientModelError leaves
 * no retry to a limit that resets more than an hour later. The rest is for a queue running late.
 */
const ROUTINE_RETRY_TEXT_MS = 2 * 60 * 60_000;

/**
 * Empties what the ended runs of cleared chats kept of them: the text that started each run, and
 * what its tools were asked and answered. The rows stay with their ids, statuses and keys, which
 * retries, approvals and charges go by. The caller has locked the chat and cancelled its runs.
 */
export async function clearRunContent(
  tx: Prisma.TransactionClient,
  threadIds: readonly string[],
): Promise<void> {
  const ended = Prisma.sql`r."threadId" = ANY(${threadIds}::text[])
    AND r.status IN ('completed', 'failed', 'cancelled')`;
  await runAsSystemInTransaction(tx, "empty what every member's runs kept of a cleared chat", () =>
    clearEndedRuns(tx, ended),
  );
}

async function clearEndedRuns(tx: Prisma.TransactionClient, ended: Prisma.Sql): Promise<void> {
  // Before the effects: a phone's answer locks its invocation first, then its effect. One the
  // phone never claimed did not start, and nobody is left to read its answer.
  await tx.$executeRaw`
    UPDATE device_invocations i
    SET input = '{}', result = NULL, phase = CASE i.phase WHEN 'queued' THEN 'expired' ELSE i.phase END
    FROM runs r
    WHERE r.id = i."runId" AND ${ended} AND (i.input <> '{}' OR i.result IS NOT NULL OR i.phase = 'queued')`;
  // A call still running is closed, so a result that comes late is not stored: a worker only
  // settles a call it finds open. One that was never approved must not end up as approved.
  // The app stays: a later screen call goes ahead on an earlier approval for it (screenApprovalId).
  await tx.$executeRaw`
    UPDATE external_effects e
    SET status = CASE
          WHEN e.status = ANY(${approvalEffectStatusSources("uncertain").in}::text[]) THEN 'uncertain'
          WHEN e.status = ANY(${approvalEffectStatusSources("denied").in}::text[]) THEN 'denied'
          ELSE e.status END,
        request = CASE WHEN e.kind = ANY(${[...USER_COMPUTER_SCREEN_TOOLS]}::text[])
          THEN jsonb_strip_nulls(jsonb_build_object('app', e.request->'app')) ELSE '{}' END,
        "batchActions" = NULL, result = NULL, "reviewReason" = NULL
    FROM runs r
    WHERE r.id = e."runId" AND ${ended} AND e.kind <> ${MEDIA_JOB_KIND}
      AND (e.request <> '{}' OR e.result IS NOT NULL OR e."batchActions" IS NOT NULL
        OR e."reviewReason" IS NOT NULL OR e.status IN ('intended', 'executing'))`;
  // Media jobs saved by an earlier version hold their prompt; the rest is what they are checked and
  // charged by, also after the clear. Posting one locks it before the chat, so a job being posted
  // now is passed over rather than waited for.
  await tx.$executeRaw`
    UPDATE external_effects SET request = request - 'prompt'
    WHERE id IN (
      SELECT e.id FROM external_effects e JOIN runs r ON r.id = e."runId"
      WHERE ${ended} AND e.kind = ${MEDIA_JOB_KIND} AND jsonb_exists(e.request, 'prompt')
      FOR UPDATE OF e SKIP LOCKED)`;
  // Only a scheduled run that retryRoutineRun may still start once more keeps its text.
  const retryable = new Date(Date.now() - ROUTINE_RETRY_TEXT_MS);
  await tx.$executeRaw`
    UPDATE tasks t SET prompt = ''
    WHERE t.prompt <> '' AND t.id IN (SELECT r."taskId" FROM runs r WHERE ${ended})
      AND NOT EXISTS (
        SELECT 1 FROM runs r WHERE r."taskId" = t.id AND (
          r.status NOT IN ('completed', 'failed', 'cancelled')
          OR (r.trigger = 'routine' AND r.status = 'failed' AND r."retryOfRunId" IS NULL
            AND r."completedAt" > ${retryable}::timestamp(3)
            AND EXISTS (
              SELECT 1 FROM routines s WHERE s.id = r."routineId"
                AND (s.active OR s.crons = ARRAY[${ONCE_ROUTINE_CRON}]::text[]))
            AND NOT EXISTS (
              SELECT 1 FROM runs later
              WHERE later."routineId" = r."routineId" AND later."createdAt" > r."createdAt"))))`;
}
