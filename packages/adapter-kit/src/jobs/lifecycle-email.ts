import type { BackgroundJob, BackgroundJobPayloads } from "../background-jobs.js";

/** A few tries ride out a database or queue blip; a send that was claimed is never repeated. */
const LIFECYCLE_EMAIL_MAX_ATTEMPTS = 5;

/**
 * One lifecycle mail for one owner of one organization, due at `availableAt`. Keyed by kind,
 * person and organization, so scheduling it again moves the one job, and a person's mails share
 * a queue, so two that are due together run one after the other.
 */
export function lifecycleEmailJob(
  payload: BackgroundJobPayloads["email.lifecycle"],
  availableAt: Date,
): BackgroundJob {
  return {
    name: "email.lifecycle",
    payload,
    availableAt,
    replaceKey: `email.lifecycle:${payload.kind}:${payload.userId}:${payload.organizationId}`,
    queueName: `email.lifecycle:${payload.userId}`,
    maxAttempts: LIFECYCLE_EMAIL_MAX_ATTEMPTS,
  };
}
