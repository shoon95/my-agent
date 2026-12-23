import { MAIN_BOT_NAME } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { canViewBot, visibleBotWhere } from "./bot-access.js";

/**
 * The bot this person chose as their own, while it is not archived and they can open it.
 * Null falls back to the bot named Chief. The private assistant's `readCore` keeps the same rule.
 */
export async function chosenMainBotId(
  db: Pick<PrismaClient, "bot">,
  userId: string,
): Promise<string | null> {
  const bot = await runAsSystem("a person's main bot, in any of their Spaces", () =>
    db.bot.findFirst({
      where: {
        mainForUsers: { some: { id: userId } },
        archivedAt: null,
        space: { memberships: { some: { userId } } },
        OR: [
          visibleBotWhere(userId, false),
          { space: { memberships: { some: { userId, role: "owner" } } } },
        ],
      },
      select: { id: true },
    }),
  );
  return bot?.id ?? null;
}

/** Whether this is the person's main bot: the one they chose, or else the one named Chief. */
export async function isMainBot(
  db: Pick<PrismaClient, "bot">,
  userId: string,
  bot: { id: string; name: string },
): Promise<boolean> {
  const chosen = await chosenMainBotId(db, userId);
  return chosen ? bot.id === chosen : bot.name === MAIN_BOT_NAME;
}

/** Refuses a bot the person cannot open in any of their Spaces. */
export async function assertCanBeMainBot(
  db: Pick<PrismaClient, "bot" | "spaceMember">,
  userId: string,
  botId: string,
): Promise<void> {
  await runAsSystem("check a person's choice of main bot in any of their Spaces", async () => {
    const bot = await db.bot.findFirst({
      where: { id: botId, archivedAt: null, space: { memberships: { some: { userId } } } },
      select: { spaceId: true },
    });
    if (!bot || !(await canViewBot(db, { spaceId: bot.spaceId, userId }, botId)))
      throw new IsolationError();
  });
}

/**
 * Keeps a person's Chief their main bot through a new name, when it is the one bot that reads their
 * mail and schedule: no choice of theirs counts, and no other Chief of theirs is in a Space only
 * they are in. Call it before the rename locks a chat or the bot, as every writer takes the user
 * row first, and call what it returns once the bot is renamed.
 */
export async function mainBotBeforeRename(
  tx: Prisma.TransactionClient,
  botId: string,
  name: unknown,
): Promise<(() => Promise<unknown>) | undefined> {
  if (typeof name !== "string" || name === MAIN_BOT_NAME) return;
  const chief = await tx.bot.findUnique({
    where: { id: botId, name: MAIN_BOT_NAME },
    select: { userId: true },
  });
  if (!chief) return;
  const { userId } = chief;
  const asSystem = <T>(fn: () => Promise<T>) =>
    runAsSystemInTransaction(tx, "keep a renamed Chief as its person's main bot", fn);
  return asSystem(async () => {
    await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR NO KEY UPDATE`;
    if (await chosenMainBotId(tx, userId)) return;
    const readers = await tx.bot.findMany({
      where: {
        userId,
        name: MAIN_BOT_NAME,
        archivedAt: null,
        space: { createdByUserId: userId, memberships: { some: { userId }, every: { userId } } },
      },
      select: { id: true },
    });
    if (readers.length !== 1 || readers[0]?.id !== botId) return;
    return () =>
      asSystem(() => tx.user.update({ where: { id: userId }, data: { mainBotId: botId } }));
  });
}
