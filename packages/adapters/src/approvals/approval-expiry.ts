import type {
  BackgroundJobPayloads,
  JobPublisher,
  JobTransaction,
  NotificationProvider,
} from "@rakazo/adapter-kit";
import { approvalExpireJob, approvalMissedJobKey } from "@rakazo/adapter-kit";
import {
  approvalCardExpires,
  displayName,
  isRunWorking,
  unattendedApprovalExpireAfterMs,
} from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { storedMessageBlocks } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { notifyRun } from "../runs/lifecycle/run-notifications.js";
import { wakeRun } from "../runs/wakeups/wake-run.js";

/** Longer than sending a push can take, so an ended run's own alert is out or lost by then. */
const RUN_ALERT_WINDOW_MS = 2 * 60_000;

/**
 * When to push a notice again after its push failed. One send, with its own quick retries, takes
 * under a minute, so each outlasts the send before it. The last goes out about 20 minutes after
 * the first: that outlasts a short outage, and later the news is too old to interrupt with.
 */
const PUSH_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];

/**
 * Schedules the end of an approval card an unattended run posts, in the transaction that pauses
 * the run for it. A run someone is watching keeps its card open until answered.
 */
export async function scheduleApprovalExpiry(
  jobs: JobPublisher,
  tx: JobTransaction,
  card: { trigger: string; runId: string; effectId: string },
  now = Date.now(),
): Promise<void> {
  if (!approvalCardExpires(card.trigger)) return;
  await jobs.enqueueIn(
    tx,
    approvalExpireJob(card.runId, card.effectId, new Date(now + unattendedApprovalExpireAfterMs())),
  );
}

/**
 * Ends an approval card an unattended run posted (see approvalCardExpires) if it is still
 * unanswered: the action is not done, and the run resumes told nobody answered in time.
 */
export async function expireApprovalCard(
  deps: { prisma: PrismaClient; events: ThreadEvents; jobs: JobPublisher },
  input: { runId: string; effectId: string },
): Promise<void> {
  const run = await deps.prisma.run.findUnique({
    where: { id: input.runId },
    select: { status: true, spaceId: true, userId: true },
  });
  if (run?.status !== "waiting_input") return;
  const messages = await deps.prisma.message.findMany({
    where: { runId: input.runId, role: "bot" },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { id: true, threadId: true, blocks: true },
  });
  const card = messages.find((message) =>
    storedMessageBlocks(message).some(
      (block) =>
        block.kind === "ask" &&
        block.approvalEffectId === input.effectId &&
        block.status !== "answered",
    ),
  );
  if (!card) return;
  // Queued before the answer, so stopping between the two loses no notice.
  await scheduleMissedNotice(
    deps.jobs,
    { runId: input.runId, messageId: card.id },
    Date.now() + RUN_ALERT_WINDOW_MS,
  );
  const answered = await deps.events.answerRunInput({
    spaceId: run.spaceId,
    threadId: card.threadId,
    runId: input.runId,
    messageId: card.id,
    answeredByUserId: run.userId,
    answer: "deny",
    expired: true,
  });
  if (answered) await wakeRun(deps.jobs, input.runId);
}

function scheduleMissedNotice(
  jobs: JobPublisher,
  payload: BackgroundJobPayloads["approval.missed"],
  at: number,
): Promise<void> {
  return jobs.enqueue({
    name: "approval.missed",
    payload,
    availableAt: new Date(at),
    replaceKey: approvalMissedJobKey(payload.runId),
  });
}

/**
 * Tells the person that nobody answered an approval in time, unless an alert of its run reached
 * them after the card expired: that alert removes this job (see notifyRun). Waits until the run
 * has stopped working, so it knows what the run sent however the run ended.
 */
export async function notifyMissedApproval(
  deps: {
    prisma: PrismaClient;
    events: ThreadEvents;
    jobs: JobPublisher;
    notifications?: NotificationProvider;
  },
  input: BackgroundJobPayloads["approval.missed"],
): Promise<void> {
  const run = await deps.prisma.run.findUnique({
    where: { id: input.runId },
    select: {
      id: true,
      status: true,
      completedAt: true,
      updatedAt: true,
      spaceId: true,
      userId: true,
      botId: true,
      threadId: true,
      trigger: true,
      bot: { select: { name: true, archivedAt: true } },
    },
  });
  const card = await deps.prisma.message.findUnique({
    where: { id: input.messageId },
    select: { id: true, threadId: true, blocks: true },
  });
  const missed =
    card &&
    storedMessageBlocks(card).some(
      (block) => block.kind === "ask" && block.expired && !block.redone,
    );
  if (!run || run.bot.archivedAt || !missed) return;
  const stoppedAt = isRunWorking(run.status)
    ? Date.now()
    : (run.completedAt ?? run.updatedAt).getTime();
  const due = stoppedAt + RUN_ALERT_WINDOW_MS;
  if (due > Date.now()) {
    await scheduleMissedNotice(deps.jobs, input, due);
    return;
  }
  const user = await deps.prisma.user.findUnique({
    where: { id: run.userId },
    select: { locale: true },
  });
  const korean = user?.locale?.startsWith("ko");
  const name = displayName(run.bot.name, "Bot");
  const pushRetry = input.pushRetry ?? 0;
  const retryDelay = PUSH_RETRY_DELAYS_MS[pushRetry];
  // Queued before the send, so a failed push or a server that stops here only pushes again: open
  // apps show an alert each time it is published.
  if (retryDelay !== undefined)
    await scheduleMissedNotice(
      deps.jobs,
      { ...input, pushRetry: pushRetry + 1 },
      Date.now() + retryDelay,
    );
  const notified = notifyRun(
    deps,
    run,
    {
      kind: "help",
      title: korean ? `${name} 승인 시간 지남` : `${name} approval expired`,
      body: korean
        ? "승인 시간이 지나 하지 않았어요."
        : "Nobody approved it in time, so it was not done.",
      botId: run.botId,
      threadId: run.threadId,
    },
    { retryOnFailure: true, pushOnly: pushRetry > 0 },
  );
  await bestEffort(
    "tell of an expired approval",
    notified.then(() => deps.jobs.cancel(approvalMissedJobKey(run.id))),
  );
}
