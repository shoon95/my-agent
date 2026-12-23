import type { ChatFindOutput } from "@rakazo/contracts";
import { CHAT_FIND_LIMIT } from "@rakazo/contracts";
import { chatFindMatcher, projectBotMentions } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { shownMessageText } from "./chat-export.js";
import { exportMessagePages } from "./thread-message-pages.js";

/**
 * Finds the messages of one chat that show `query`, newest first. It reads the chat itself: the
 * search index of an encrypted chat holds only how words start, so it misses the "회의" in
 * "주간회의" and any single syllable. The caller has already checked it can read the chat.
 */
export async function findInChat(
  prisma: PrismaClient,
  threadId: string,
  query: string,
  signal?: AbortSignal,
): Promise<ChatFindOutput> {
  const messageIds: string[] = [];
  const found = new Set<string>();
  const matches = chatFindMatcher(query);
  if (!matches) return { messageIds, more: false };
  const pages = exportMessagePages(prisma, threadId, 500, { format: "markdown", signal });
  for await (const messages of pages) {
    // The chat draws new bots' notices inside the reply after them, so all of these are one match.
    const { foldedInto } = projectBotMentions(messages);
    for (const message of messages.toReversed()) {
      const shownIn = foldedInto.get(message.id) ?? message.id;
      if (found.has(shownIn) || !matches(shownMessageText(message))) continue;
      if (messageIds.length === CHAT_FIND_LIMIT) return { messageIds, more: true };
      found.add(shownIn);
      messageIds.push(message.id);
    }
  }
  return { messageIds, more: false };
}
