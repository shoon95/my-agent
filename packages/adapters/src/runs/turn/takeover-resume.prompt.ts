import type { TakeoverResumeCheckpoint } from "./takeover-resume.js";

/** Shown when desktop tools are gated because the user still holds the screen. */
export const DESKTOP_HELD_FOR_TAKEOVER_MESSAGE =
  "The user has the screen. File and shell tools still work.";

export function takeoverResumeFromRelease(reason: unknown): {
  checkpoint: TakeoverResumeCheckpoint;
  promptNote: string;
} {
  if (reason === "skipped") {
    return {
      checkpoint: "takeover-skipped",
      promptNote:
        "The user skipped this step. Continue without assuming that step was done. Take a fresh screenshot before acting on the screen. Do not request takeover again for this same step unless you still cannot proceed.",
    };
  }
  if (reason === "returned") {
    return {
      checkpoint: "takeover-returned",
      promptNote:
        "The user closed the screen without saying whether this step is done. Take a fresh screenshot and check for yourself. If it is done, continue. If it is not, do not assume it was: ask again only for what is still missing.",
    };
  }
  return {
    checkpoint: "takeover",
    promptNote:
      "The user finished on the computer. Take a fresh screenshot before acting on the screen. Do not request takeover again for this same step.",
  };
}
