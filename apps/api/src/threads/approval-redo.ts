import type { JobPublisher } from "@rakazo/adapter-kit";
import type { Actor, MessageBlock } from "@rakazo/contracts";
import { APPROVAL_REDO_NONCE_PREFIX } from "@rakazo/contracts";
import { approvalRedoState, ClientError } from "@rakazo/core";
import { messageReplyPreview } from "@rakazo/core/message-quote";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  changeMessageBlocks,
  createThreadMessageInTransaction,
  IsolationError,
  loadMessageAuthor,
  readMessageBlocks,
  SpaceDeletionInProgressError,
  spaceTakesWork,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  touchGroupUpdatedAt,
  withTransactionRetry,
} from "@rakazo/db";
import { assertTeachingSendAllowed } from "../bots/taught-skills.js";
import { enqueueRunsNeedingContinue } from "./send-receipt.js";
import type { ThreadTarget } from "./thread-target.js";
import { lockAndLoadGroupMembers } from "./thread-target.js";

/**
 * Asks for the action of an expired approval card again, in a run the person starts: the old call
 * never runs, and the new one asks for its own approval, which does not expire. Only the person
 * the card waited for may, once per card. The request shows in the chat as a reply to the card.
 */
export async function redoExpiredApproval(
  deps: { prisma: PrismaClient; jobs: JobPublisher; events: ThreadEvents },
  actor: Actor,
  target: ThreadTarget,
  input: { messageId: string; text: string },
): Promise<void> {
  const { spaceId, userId } = actor;
  const { threadId } = target;
  const started = await withTransactionRetry(() =>
    deps.prisma.$transaction(async (tx) => {
      if (!(await spaceTakesWork(tx, spaceId))) throw new SpaceDeletionInProgressError();
      const members =
        target.kind === "group" ? await lockAndLoadGroupMembers(tx, actor, target) : undefined;
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
      const message = await tx.message.findFirst({
        where: { id: input.messageId, threadId, role: "bot" },
        select: { id: true, blocks: true, runId: true },
      });
      const expired = message?.runId
        ? await tx.run.findUnique({
            where: { id: message.runId },
            select: { botId: true, userId: true },
          })
        : null;
      if (!message || !expired) throw new IsolationError();
      const { botId } = expired;
      if (expired.userId !== userId) {
        throw new ClientError(
          "FORBIDDEN",
          "Only the person this approval was for can do it again.",
        );
      }
      const states = readMessageBlocks(message).blocks.map((block) =>
        block.kind === "ask" ? { block, state: approvalRedoState(block, userId) } : undefined,
      );
      const card = states.find((item) => item?.state === "offered")?.block;
      if (!card?.approvalEffectId) {
        // A second press, or a request sent again after its answer was lost.
        if (states.some((item) => item?.state === "done")) return null;
        throw new ClientError("CONFLICT", "This approval has not expired.");
      }
      if (members && !members.some((member) => member.botId === botId)) {
        throw new ClientError("CONFLICT", "This bot is no longer in the group.");
      }
      if (target.kind === "bot") await assertTeachingSendAllowed(tx, actor, botId);

      const edited = changeMessageBlocks(message, (block) =>
        block.kind === "ask" && block.approvalEffectId === card.approvalEffectId
          ? { ...block, redone: true as const }
          : block,
      );
      if (!edited) throw new IsolationError();
      await tx.message.update({ where: { id: message.id }, data: { blocks: edited.stored } });
      await appendEventInTransaction(tx, {
        spaceId,
        threadId,
        botId,
        type: "thread.message.updated",
        payload: { messageId: message.id, role: "bot", blocks: edited.blocks },
      });

      const blocks: MessageBlock[] = [{ kind: "text", text: input.text }];
      const clientNonce = `${APPROVAL_REDO_NONCE_PREFIX}${card.approvalEffectId}`;
      const request = await createThreadMessageInTransaction(tx, {
        threadId,
        role: "user",
        authorUserId: userId,
        blocks,
        replyToMessageId: message.id,
        clientNonce,
      });
      const task = await tx.task.create({
        data: { spaceId, botId, threadId, userId, prompt: input.text, status: "queued" },
      });
      const run = await tx.run.create({
        data: {
          spaceId,
          botId,
          threadId,
          taskId: task.id,
          userId,
          status: "queued",
          trigger: "user",
          clientNonce,
          sourceMessageId: request.id,
        },
        select: { id: true, status: true },
      });
      await tx.message.update({ where: { id: request.id }, data: { runId: run.id } });
      if (target.kind === "group") await touchGroupUpdatedAt(tx, target.groupId);
      const event = await appendEventInTransaction(tx, {
        spaceId,
        threadId,
        botId,
        runId: run.id,
        type: "thread.message.created",
        payload: {
          messageId: request.id,
          seq: request.seq,
          role: "user",
          blocks,
          author: await loadMessageAuthor(tx, userId),
          runIds: [run.id],
          replyToMessageId: message.id,
          replyPreview: messageReplyPreview(edited.blocks, "bot", botId),
        },
      });
      return { run, seq: event.seq };
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
  if (!started) return;
  await Promise.all([
    enqueueRunsNeedingContinue(deps.jobs, [started.run]),
    deps.events.notify(threadId, started.seq),
    deps.events.publishSpaceChange?.(spaceId, "runs"),
  ]);
}
