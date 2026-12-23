import { ORPCError } from "@orpc/server";
import { wakeRun } from "@rakazo/adapters";
import type { Actor, CardAnswer } from "@rakazo/contracts";
import { FIRST_BOT_SPAWN_KEY } from "@rakazo/contracts";
import { CARD_NOT_WAITING_ERROR, ClientError, resolveAskChoice } from "@rakazo/core";
import type { AnswerRunInput } from "@rakazo/db";
import {
  AnswerTooLongError,
  createExternalConversationRepos,
  storedMessageBlocks,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { RouterDeps } from "../router.js";
import { assertShownThread } from "./chat-moved.js";
import { resolveThreadTarget } from "./thread-target.js";

export type CardAnswerDeps = Pick<RouterDeps, "prisma" | "events" | "jobs" | "analytics">;
/** The chat a card is in, which its reader must be able to open. */
type CardChat =
  | { botId?: string; groupId?: string; sideThreadId?: string; expectedThreadId?: string }
  | { externalConversationId: string };

async function cardThreadId(
  { prisma }: CardAnswerDeps,
  actor: Actor,
  chat: CardChat,
): Promise<string> {
  if ("externalConversationId" in chat) {
    const conversations = createExternalConversationRepos(prisma);
    return (await conversations.ownThread(actor, chat.externalConversationId)).threadId;
  }
  const target = await resolveThreadTarget(prisma, actor, chat);
  assertShownThread(target, chat.expectedThreadId);
  return target.threadId;
}

/** Answers the card a run waits on, once, and lets the run go on. */
export async function answerCard(
  deps: CardAnswerDeps,
  actor: Actor,
  input: CardChat & CardAnswer,
  inspect?: AnswerRunInput["inspect"],
): Promise<{ ok: true }> {
  const threadId = await cardThreadId(deps, actor, input);
  const firstBotIntroMethod = deps.analytics
    ? await bestEffort(
        "classify first-bot intro card answer",
        (async () => {
          const introRun = await deps.prisma.run.findFirst({
            where: {
              id: input.runId,
              spaceId: actor.spaceId,
              trigger: "created",
              bot: { spawnKey: FIRST_BOT_SPAWN_KEY },
            },
            select: { id: true },
          });
          if (!introRun) return null;
          if (input.dismiss) return "dismissed" as const;
          const message = await deps.prisma.message.findFirst({
            where: { id: input.messageId, threadId },
            select: { id: true, blocks: true },
          });
          const ask = message
            ? storedMessageBlocks(message).find((block) => block.kind === "ask")
            : undefined;
          return ask?.kind === "ask" && resolveAskChoice(input.answer, ask.actions)
            ? ("option" as const)
            : ("freeform" as const);
        })(),
      )
    : null;
  const answered = await deps.events
    .answerRunInput({
      spaceId: actor.spaceId,
      threadId,
      runId: input.runId,
      messageId: input.messageId,
      answeredByUserId: actor.userId,
      approvalEffectId: input.approvalEffectId,
      answer: input.answer,
      clientNonce: input.clientNonce,
      fields: input.fields,
      username: input.username,
      remember: input.remember,
      dismiss: input.dismiss,
      inspect,
    })
    .catch((error: unknown) => {
      if (error instanceof AnswerTooLongError) throw new ClientError("BAD_REQUEST", error.message);
      throw error;
    });
  if (!answered) {
    throw new ORPCError("CONFLICT", {
      message: CARD_NOT_WAITING_ERROR,
    });
  }
  if (firstBotIntroMethod) {
    deps.analytics?.capture(actor.userId, {
      name: "onboarding_opener_answered",
      opener: "intro_ask",
      method: firstBotIntroMethod,
    });
  }
  await wakeRun(deps.jobs, input.runId);
  return { ok: true as const };
}
