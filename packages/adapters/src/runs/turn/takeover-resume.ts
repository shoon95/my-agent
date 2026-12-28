import { takeoverResumeFromRelease } from "./takeover-resume.prompt.js";

export const TAKEOVER_RESUME_CHECKPOINTS = [
  "takeover",
  "takeover-skipped",
  "takeover-returned",
] as const;

export type TakeoverResumeCheckpoint = (typeof TAKEOVER_RESUME_CHECKPOINTS)[number];

export function takeoverCheckpointOf(
  checkpoint: string | null | undefined,
): TakeoverResumeCheckpoint | null {
  return TAKEOVER_RESUME_CHECKPOINTS.find((known) => known === checkpoint) ?? null;
}

const RELEASE_REASONS = {
  takeover: "done",
  "takeover-skipped": "skipped",
  "takeover-returned": "returned",
} as const;

export type TakeoverContinuePlan = {
  resumeCheckpoint: TakeoverResumeCheckpoint | null;
  heldForTakeover: boolean;
  takeoverResume: ReturnType<typeof takeoverResumeFromRelease> | null;
};

export function takeoverContinuePlan(run: {
  status: string;
  checkpoint: string | null;
}): TakeoverContinuePlan {
  const resumeCheckpoint = takeoverCheckpointOf(run.checkpoint);
  const heldForTakeover = run.status === "waiting_takeover" && !resumeCheckpoint;
  return {
    resumeCheckpoint,
    heldForTakeover,
    takeoverResume: resumeCheckpoint
      ? takeoverResumeFromRelease(RELEASE_REASONS[resumeCheckpoint])
      : null,
  };
}

/** Pin the observed lease too. Another attempt can return to the same status and checkpoint. */
export function continueRunClaimFence(run: {
  status: string;
  checkpoint: string | null;
  leaseFence: number;
}) {
  return {
    status: run.status,
    checkpoint: run.checkpoint,
    leaseFence: run.leaseFence,
  };
}

/** If release stamped a checkpoint while this continue was held, rebuild the plan from it. */
export function refreshTakeoverContinuePlan(
  plan: TakeoverContinuePlan,
  current: { status: string; checkpoint: string | null },
): TakeoverContinuePlan {
  if (!plan.heldForTakeover) return plan;
  if (!takeoverCheckpointOf(current.checkpoint)) return plan;
  return takeoverContinuePlan(current);
}
