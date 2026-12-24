import type {
  AdapterContext,
  JobPublisher,
  NotificationMessage,
  NotificationProvider,
} from "@rakazo/adapter-kit";
import { quietHoursEndJob } from "@rakazo/adapter-kit";
import type { QuietHours } from "@rakazo/contracts";
import { chatAlertNeedsAttention } from "@rakazo/contracts";
import { quietHoursEnd } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  countUnreadInboxChats,
  holdPushFor,
  quietHoursSelect,
  readQuietHours,
  restoreHeldPushes,
  runAsSystem,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  takeHeldPushes,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { notificationChat, publishChatAlert } from "../runs/lifecycle/run-notifications.js";

type QuietHoursDeps = { prisma: PrismaClient; jobs: JobPublisher };

/** What one person chose about their notifications, read once per push. */
export type NotificationPreferences = {
  sounds: boolean;
  /** When the quiet hours running now end; null outside them. */
  quietUntil: Date | null;
};

export async function readNotificationPreferences(
  prisma: PrismaClient,
  userId: string,
): Promise<NotificationPreferences | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { notificationSounds: true, timezone: true, ...quietHoursSelect },
  });
  return (
    user && {
      sounds: user.notificationSounds,
      quietUntil: quietHoursEnd(readQuietHours(user), user.timezone, new Date()),
    }
  );
}

/** Notes the push for the chat it is about, and schedules the one that ends the quiet hours. */
export async function holdPush(
  { prisma, jobs }: QuietHoursDeps,
  message: NotificationMessage,
  { userId, spaceId }: AdapterContext,
  until: Date,
): Promise<void> {
  const { threadId, messageId } = message;
  const kind = chatAlertNeedsAttention(message.kind) ? "help" : "completion";
  await runAsSystem("hold a push for quiet hours", () =>
    withTransactionRetry(() =>
      prisma.$transaction(async (tx) => {
        await holdPushFor(tx, { threadId, spaceId, userId }, { kind, messageId });
        await jobs.enqueueIn(tx, quietHoursEndJob(userId, until));
      }, THREAD_LOCK_TRANSACTION_OPTIONS),
    ),
  );
}

/**
 * One push for everything quiet hours held back and the person has not read since, then the same
 * to open web tabs. Hours moved later, or a server that was off until the next night, wait for
 * the end that applies now.
 */
export async function sendHeldPushes(
  deps: QuietHoursDeps & {
    notifications?: NotificationProvider;
    events?: Pick<ThreadEvents, "publishChatAlert">;
  },
  userId: string,
): Promise<void> {
  const { prisma, notifications } = deps;
  if (!notifications) return;
  const quietUntil = (await readNotificationPreferences(prisma, userId))?.quietUntil;
  if (quietUntil) {
    await deps.jobs.enqueue(quietHoursEndJob(userId, quietUntil));
    return;
  }
  const held = await takeHeldPushes(prisma, userId);
  const [first] = held;
  if (!first) return;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
    const text = quietHoursSummary(held.length, user?.locale);
    const summary = { afterQuietHours: true as const, ...text };
    const { spaceId, botId, threadId, groupId, externalConversationId, sideChat, kind } = first;
    const delivery = await notifications.send(
      {
        kind,
        ...summary,
        botId,
        threadId,
        ...notificationChat(kind, groupId, externalConversationId),
        ...(sideChat ? { sideThreadId: threadId } : {}),
        badge: await bestEffort(
          "count unread chats",
          countUnreadInboxChats(prisma, { userId, spaceId }),
        ),
        // A desktop app gets the push, open or not.
        alertPublishedAt: Promise.resolve(null),
      },
      {
        operationId: "notify",
        traceId: botId,
        spaceId,
        userId,
        botId,
        signal: new AbortController().signal,
      },
    );
    // Only now, so a push that is tried again tells the tabs once. A tab follows one Space.
    const unpushed = delivery === "undeliverable" ? { unpushed: true as const } : {};
    const tabs = held.filter((chat, i) => held.findIndex((c) => c.spaceId === chat.spaceId) === i);
    for (const { spaceId, groupId, externalConversationId: team, sideChat, ...chat } of tabs) {
      const beside = sideChat ? { sideThreadId: chat.threadId } : {};
      const message = { ...chat, ...summary, ...unpushed, ...beside };
      await publishChatAlert(deps.events, { spaceId, userId }, message, groupId, team);
    }
  } catch (error) {
    await restoreHeldPushes(prisma, userId, held);
    throw error;
  }
}

/** Tells what was held so far at the end that applies now: at once when no hours are running. */
export async function moveQuietHoursEnd(
  jobs: JobPublisher,
  userId: string,
  hours: QuietHours | null | undefined,
  timezone: string | null | undefined,
): Promise<void> {
  const now = new Date();
  const until = quietHoursEnd(hours, timezone, now) ?? now;
  await bestEffort("move the end of quiet hours", jobs.enqueue(quietHoursEndJob(userId, until)));
}

/** Counts chats, as the badge and the chat list do. */
function quietHoursSummary(chats: number, locale: string | null | undefined) {
  return locale?.startsWith("ko")
    ? {
        title: "방해 금지 시간이 끝났어요",
        body: `그동안 새 소식이 온 대화가 ${chats}개 있어요.`,
      }
    : {
        title: "Quiet hours are over",
        body: `${chats} ${chats === 1 ? "chat has" : "chats have"} news for you.`,
      };
}
