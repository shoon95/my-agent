import {
  blocksToAgentHistoryText,
  botMessageContext,
  containsOutsideText,
  HELPER_RESULT_TRIGGER,
  isDeliveryMessage,
} from "@rakazo/core";
import type { PrismaClient, Run } from "@rakazo/db";
import { storedMessageBlocks, teamChatMessagesFromOthers } from "@rakazo/db";
import {
  ROUTINE_APP_DATA_NOTE,
  ROUTINE_MCP_EVENT_NOTE_START,
  ROUTINE_RESTOCK_NOTE_START,
} from "../../routines/routine-watch.prompt.js";
import { parsedToolHistory } from "./reply-context.js";

type StartedRun = Pick<Run, "trigger" | "delegatedFromRunId" | "sourceMessageId" | "threadId">;

/**
 * Whether a routine's task carries text from outside. The task keeps the event, restock or app
 * note from when the run fired, even if the routine changes later: an event's payload, a product
 * page's fields, what an app returned.
 */
export function watchedOutsideInput(run: { trigger: string }, prompt: string): boolean {
  return (
    run.trigger === "routine" &&
    [ROUTINE_MCP_EVENT_NOTE_START, ROUTINE_RESTOCK_NOTE_START, ROUTINE_APP_DATA_NOTE].some((note) =>
      prompt.includes(note),
    )
  );
}

/** Whether text that wakes a bot is outside content: a webhook's, a watch's, a transcript or a share. */
function wakesWithOutsideText(trigger: string, text: string): boolean {
  return (
    trigger === "webhook" || watchedOutsideInput({ trigger }, text) || containsOutsideText(text)
  );
}

/** Which of the messages a bot wrote came after its run read outside content. */
async function sentAfterReading(
  prisma: Pick<PrismaClient, "message">,
  where: { runId: string } | { threadId: string } | { id: string } | { id: { in: string[] } },
): Promise<string[]> {
  const sent = await prisma.message.findMany({ where, select: { id: true, toolHistory: true } });
  return sent
    .filter(({ toolHistory }) => parsedToolHistory(toolHistory)?.readOutside)
    .map(({ id }) => id);
}

/**
 * Whether what started this run is itself outside content, or what a helper or another bot sends
 * from a run that had read some. The bot can repeat it in a message, so it counts as read before
 * the turn starts.
 */
export async function inputIsOutside(
  prisma: Pick<PrismaClient, "message">,
  run: StartedRun,
  prompt: string,
  peer: { returnToMessageId?: string } | undefined,
): Promise<boolean> {
  if (wakesWithOutsideText(run.trigger, prompt)) return true;
  if (run.trigger === HELPER_RESULT_TRIGGER && run.delegatedFromRunId)
    return (await sentAfterReading(prisma, { runId: run.delegatedFromRunId })).length > 0;
  // A new bot's chat holds only its first task, which this run takes as its prompt.
  if (run.trigger === "spawn")
    return (await sentAfterReading(prisma, { threadId: run.threadId })).length > 0;
  // Only an agent in another Space sends without naming the message in its own chat.
  if (peer && !peer.returnToMessageId) return true;
  // A group handoff starts the next bot's follow-up from the message that hands over.
  const sentAs =
    peer?.returnToMessageId ?? (run.trigger === "follow_up" ? run.sourceMessageId : undefined);
  return sentAs ? (await sentAfterReading(prisma, { id: sentAs })).length > 0 : false;
}

/**
 * The messages that woke this bot with outside content, by the same rule as the runs they
 * started, and what other people wrote in a connected chat app. They stay in the chat for later
 * turns even when the turn they started said nothing.
 */
export async function outsideWakeMessages(
  prisma: Pick<PrismaClient, "message" | "run"> & Parameters<typeof teamChatMessagesFromOthers>[0],
  messages: ReadonlyArray<{ id: string; role: string; blocks: unknown }>,
  externalConversationId: string | null,
): Promise<Set<string>> {
  const received = messages
    .filter(({ role }) => role === "user")
    .map((message) => ({ id: message.id, blocks: storedMessageBlocks(message) }));
  const delivered = received.filter(({ blocks }) => isDeliveryMessage(blocks));
  const told = received.flatMap(({ id, blocks }) => {
    const sentAs = botMessageContext(blocks)?.returnToMessageId;
    return sentAs ? [{ id, sentAs }] : [];
  });
  const elsewhere = received.filter(({ blocks }) =>
    blocks.some(
      (block) =>
        block.kind === "channel_message" ||
        (block.kind === "bot_message_received" && !block.returnToMessageId),
    ),
  );
  const guests = externalConversationId
    ? await teamChatMessagesFromOthers(prisma, {
        externalConversationId,
        messageIds: received.map(({ id }) => id),
      })
    : [];
  // The owner's own schedule, handed to a run that was already working, is stored the same way.
  const schedules = delivered.length
    ? await prisma.run.findMany({
        where: { sourceMessageId: { in: delivered.map(({ id }) => id) }, trigger: "routine" },
        select: { sourceMessageId: true },
      })
    : [];
  const read = told.length
    ? await sentAfterReading(prisma, { id: { in: told.map(({ sentAs }) => sentAs) } })
    : [];
  const outside = received.filter(({ id, blocks }) => {
    const scheduled = schedules.some((run) => run.sourceMessageId === id);
    const trigger = !isDeliveryMessage(blocks) ? "user" : scheduled ? "routine" : "webhook";
    return wakesWithOutsideText(trigger, blocksToAgentHistoryText(blocks));
  });
  const relayed = told.filter(({ sentAs }) => read.includes(sentAs));
  return new Set([...[...outside, ...relayed, ...elsewhere].map(({ id }) => id), ...guests]);
}
