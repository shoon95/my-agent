/**
 * `ExternalEffect.status` holds one of two lifecycles, told apart by the effect's kind: a tool
 * call's approval, or a media generation job. Each table lists where a status may move next.
 */

/** The kind of a media generation job. Every other kind is the name of the tool a call was for. */
export const MEDIA_JOB_KIND = "media_generation_job";

export const USER_COMPUTER_OBSERVE_TOOL = "user_computer_observe";
export const USER_COMPUTER_ACT_TOOL = "user_computer_act";
/** Both look at or drive one app, so one approval covers that app for the chat. */
export const USER_COMPUTER_SCREEN_TOOLS: ReadonlySet<string> = new Set([
  USER_COMPUTER_OBSERVE_TOOL,
  USER_COMPUTER_ACT_TOOL,
]);

export type ApprovalEffectStatus =
  | "intended"
  | "approved"
  | "denied"
  | "executing"
  | "completed"
  | "uncertain";

const approvalTransitions: Record<ApprovalEffectStatus, readonly ApprovalEffectStatus[]> = {
  // completed: a tool that needs no approval, or a secret request the user dismissed.
  intended: ["approved", "denied", "executing", "completed"],
  // Also denied, when a saved rule blocks the call after all. Not listed, since an answer or a
  // cancelled run, which take their sources from here, must leave an approval standing.
  approved: ["executing"],
  // intended: a secret card hands its claim back so the answer can approve the saved value.
  executing: ["completed", "uncertain", "intended"],
  denied: [],
  completed: [],
  uncertain: [],
};

export type MediaJobStatus =
  | "media_submitting"
  | "media_pending"
  | "media_polling"
  | "media_completed"
  | "media_failed";

const mediaJobTransitions: Record<MediaJobStatus, readonly MediaJobStatus[]> = {
  media_submitting: ["media_pending", "media_polling", "media_failed"],
  media_pending: ["media_polling", "media_failed"],
  // media_polling: a stale poll claim is taken over by the next poller.
  media_polling: ["media_pending", "media_polling", "media_completed", "media_failed"],
  media_completed: [],
  media_failed: [],
};

function sourcesOf<S extends string>(table: Record<S, readonly S[]>, to: S): { in: S[] } {
  return { in: (Object.keys(table) as S[]).filter((from) => table[from].includes(to)) };
}

/** The statuses an approval effect may move to `to` from, for the `where` of the write. */
export function approvalEffectStatusSources(to: ApprovalEffectStatus): {
  in: ApprovalEffectStatus[];
} {
  return sourcesOf(approvalTransitions, to);
}

/** The statuses a media job may move to `to` from, for the `where` of the write. */
export function mediaJobStatusSources(to: MediaJobStatus): { in: MediaJobStatus[] } {
  return sourcesOf(mediaJobTransitions, to);
}
