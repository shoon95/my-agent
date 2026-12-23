import { createHmac } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type {
  Actor,
  AnswerApprovalsInput,
  ApprovalAnswerOutcome,
  PendingApproval,
  WaitingApproval,
} from "@rakazo/contracts";
import { MessageBlock } from "@rakazo/contracts";
import { allowedTogether, ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { AnswerRunInput, ApprovalCall, PrismaClient } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type { RouterDeps } from "../router.js";
import type { CardAnswerDeps } from "./card-answer.js";
import { answerCard } from "./card-answer.js";

type ApprovalAsk = Extract<MessageBlock, { kind: "ask" }>;
export type ApprovalCardDeps = {
  prisma: PrismaClient;
  env: Pick<RouterDeps["env"], "approvalCardKey">;
};

/**
 * Stands for everything an approval settles: the whole card as its chat draws it, and the stored
 * call that runs once it is allowed, since a card can cut or redact what it shows of that call.
 * Keyed, so what the card hides cannot be found by hashing guesses.
 */
function cardDigest({ env }: ApprovalCardDeps, card: ApprovalAsk, call?: ApprovalCall): string {
  const { kind = null, request = null, batchActions = null } = call ?? {};
  return createHmac("sha256", env.approvalCardKey)
    .update(stableJsonValue({ card, kind, request, batchActions }))
    .digest("base64url");
}

/** Adds what answering several of these cards at once needs. */
export async function forAnsweringTogether(
  deps: ApprovalCardDeps,
  cards: PendingApproval[],
): Promise<WaitingApproval[]> {
  if (!cards.length) return [];
  // Read as the answer reads the stored card, which drops what no app shows.
  const asks = cards.map(({ message }) => MessageBlock.parse(message.blocks[0]) as ApprovalAsk);
  const calls = await deps.prisma.externalEffect.findMany({
    where: { id: { in: asks.map((ask) => ask.approvalEffectId!) } },
    select: { id: true, kind: true, request: true, batchActions: true },
  });
  return cards.map((card, index) => {
    const ask = asks[index]!;
    const call = calls.find(({ id }) => id === ask.approvalEffectId);
    const together = Boolean(call && allowedTogether(call, ask));
    return { ...card, digest: cardDigest(deps, ask, call), together };
  });
}

/** Leaves a card waiting, as one that a press for several cards may not answer. */
class LeftOut extends Error {
  constructor(readonly outcome: ApprovalAnswerOutcome) {
    super(`This card was left out: ${outcome}`);
  }
}

/**
 * Answers each card on the route and with the checks of answering it alone, one after another. An
 * answered card stays answered if the caller goes away, and asking again finds it settled.
 */
export async function answerApprovals(
  deps: CardAnswerDeps & ApprovalCardDeps,
  actor: Actor,
  { answer, cards }: AnswerApprovalsInput,
): Promise<{ messageId: string; outcome: ApprovalAnswerOutcome }[]> {
  const results: { messageId: string; outcome: ApprovalAnswerOutcome }[] = [];
  for (const { target, runId, messageId, digest } of cards) {
    const inspect: AnswerRunInput["inspect"] = (card, call) => {
      if (!call) throw new LeftOut("single");
      if (cardDigest(deps, card, call) !== digest) throw new LeftOut("changed");
      if (answer === "allow" && !allowedTogether(call, card)) throw new LeftOut("single");
    };
    const outcome = await answerCard(
      deps,
      actor,
      { ...target, runId, messageId, answer },
      inspect,
    ).then(() => "done" as const, refusal);
    results.push({ messageId, outcome });
  }
  return results;
}

function refusal(error: unknown): ApprovalAnswerOutcome {
  if (error instanceof LeftOut) return error.outcome;
  if (error instanceof IsolationError) return "missing";
  if ((error instanceof ORPCError || error instanceof ClientError) && error.code === "CONFLICT")
    return "settled";
  getLogger().error("answer one of several approvals", error);
  return "failed";
}
