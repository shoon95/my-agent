import { redactSecrets, textEditsGiven, writesRoutinePrompt } from "@rakazo/core";
import { isPrivateBot, routineVisibleWhere } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { truncateReviewText } from "../../approvals/auto-review.prompt.js";
import { reviewOwnerMessages } from "../../approvals/review-owner-messages.js";
import { outsideOnlyTargets, taskPromptIsOutside } from "../../approvals/review-target-sources.js";
import { findRoutinesTarget } from "../../routines/routine-target.js";
import { editText } from "../../tools/text-edits.js";
import type { RunContext } from "../assembly/run-context.js";

/**
 * What Auto Review is told beyond the call: the owner's earlier messages, and the call's targets
 * that only outside content this run read named. A new site and a memory save are judged by their
 * own rules and send nothing to a party, so they get no targets.
 */
export async function reviewOwnerContext(
  ctx: RunContext,
  reviewArgs: Record<string, unknown>,
  withTargets: boolean,
) {
  // Extra context only: a failed lookup drops it and never fails the review.
  // Words from before an action was asked for again were not about it.
  const earlier = ctx.source.redoneAction
    ? []
    : ((await bestEffort("auto_review.owner_messages", ctx.trust.loadEarlierOwnerMessages())) ??
      []);
  const ownerMessages = reviewOwnerMessages(
    earlier.map((text) => redactSecrets(text, ctx.secrets)),
  );
  const targets = withTargets
    ? outsideOnlyTargets(reviewArgs, {
        ownerWords: [
          await ctx.trust.loadOwnerWords(),
          ...earlier,
          // Only a task that cannot hold outside text counts as the owner's words.
          ...(taskPromptIsOutside(ctx.run, ctx.source.ownerStartedRun, ctx.task.prompt)
            ? []
            : [ctx.task.prompt]),
        ],
        outsideText: ctx.state.outsideText,
      })
    : [];
  return {
    ...(ownerMessages.length ? { ownerMessages } : {}),
    ...(targets.length ? { outsideOnlyTargets: targets } : {}),
  };
}

/** A routine that an update changes, as it is saved now. */
type SavedRoutine = { name: string; active: boolean; prompt: string };

/**
 * The routine an update changes, and its prompt after a partial edit. That edit is applied to the
 * pinned prompt, so the reviewer sees what the save can apply.
 */
export async function routinePromptsForReview(
  ctx: RunContext,
  toolName: string,
  args: Record<string, unknown>,
  pinnedPrompt?: string,
): Promise<{ saved?: SavedRoutine; current?: string; edited?: string }> {
  if (toolName !== "schedule_update") return {};
  const saved = await savedRoutine(ctx, toolName, args);
  if (!writesRoutinePrompt(args)) return saved ? { saved } : {};
  if (textEditsGiven(args.promptEdits)) {
    if (pinnedPrompt === undefined) return saved ? { saved } : {};
    const edited = editText(pinnedPrompt, args.promptEdits, "promptEdits", "the prompt");
    return {
      ...(saved ? { saved } : {}),
      current: redactSecrets(pinnedPrompt, ctx.secrets),
      ...(edited.ok ? { edited: redactSecrets(edited.text, ctx.secrets) } : {}),
    };
  }
  return saved ? { saved, current: saved.prompt } : {};
}

/** The routines this run may see on a bot: a private chat's own, never another member's. */
export async function routineVisibilityFor(ctx: RunContext, botId: string) {
  const bot =
    botId === ctx.bot.id
      ? ctx.bot
      : await ctx.deps.prisma.bot.findFirst({
          where: { id: botId, spaceId: ctx.run.spaceId },
          select: { conversationMode: true },
        });
  return routineVisibleWhere(ctx.privateMemberUserId, bot ? isPrivateBot(bot) : false);
}

/** Enough of a saved prompt to tell what the routine does. */
const MAX_SAVED_PROMPT_CHARS = 1_500;
const MAX_BOT_SAID_CHARS = 600;

/**
 * An update names its routine by an id alone. With the routine as saved beside it, the reviewer can
 * tell what "turn it back on" means, however long ago the owner asked for the routine.
 */
export function withSavedRoutine(
  args: Record<string, unknown>,
  saved: SavedRoutine | undefined,
  botSaid = "",
): Record<string, unknown> {
  // Only the server says what is saved: a call that names it so itself would vouch for its own text.
  const { routineAsSaved: _claimed, botSaidBefore: _said, ...given } = args;
  if (!saved) return given;
  const prompt = truncateReviewText(saved.prompt, MAX_SAVED_PROMPT_CHARS);
  // An offer closes a message, so its end is what a short yes answers.
  const said = botSaid
    .trim()
    .slice(-MAX_BOT_SAID_CHARS)
    .replace(/^[\udc00-\udfff]/, "");
  return {
    ...given,
    routineAsSaved: { ...saved, prompt },
    ...(said ? { botSaidBefore: said } : {}),
  };
}

export async function savedRoutine(
  ctx: RunContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<SavedRoutine | undefined> {
  const routineId = typeof args.routineId === "string" ? args.routineId.trim() : "";
  if (!routineId) return undefined;
  const routine = await bestEffort(
    "auto_review.routine_prompt",
    findRoutinesTarget(
      { prisma: ctx.deps.prisma, fleetRun: ctx.fleetRun, botId: ctx.bot.id, thread: ctx.thread },
      toolName,
      args,
    ).then(async (target) =>
      "error" in target
        ? null
        : ctx.deps.prisma.routine.findFirst({
            where: {
              id: routineId,
              spaceId: ctx.run.spaceId,
              botId: target.botId,
              ...(target.groupThreadId ? { threadId: target.groupThreadId } : {}),
              ...(await routineVisibilityFor(ctx, target.botId)),
            },
            select: { name: true, active: true, prompt: true },
          }),
    ),
  );
  return routine
    ? {
        name: redactSecrets(routine.name, ctx.secrets),
        active: routine.active,
        prompt: redactSecrets(routine.prompt, ctx.secrets),
      }
    : undefined;
}
