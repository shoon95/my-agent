import { dueRoutineWords, isStrategicInitiativeRun } from "@rakazo/adapters";
import type { Actor, RpcInput, RunActivityRow, RunStatus, RunTrigger } from "@rakazo/contracts";
import { MessageBlock } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  BACKGROUND_RUN_TRIGGERS,
  botMessageContext,
  displayName,
  HELPER_RESULT_TRIGGER,
  inboundRoutineWords,
  isConversationalRun,
  isRunWaitingOnUser,
  plainTextFromMarkdown,
  promptForPeople,
  promptWithoutAnswers,
  skillRunName,
  truncatePlainText,
  visibleTranscriptBlock,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  memberVisibleWhere,
  Prisma,
  safeIsSpaceOwner,
  unreadFor,
  visibleBotSql,
  visibleBotWhere,
  waitingCardMessages,
} from "@rakazo/db";
import { isConnectedPrompt } from "../bots/hidden-turns.prompt.js";

const RECENT_LIMIT = 20;
// Background ticket work belongs on the board, not in the activity list. A background helper and
// the turn passing on its result show in the chat, on the helper's card.
const ACTIVITY_HIDDEN_TRIGGERS = [
  ...BACKGROUND_RUN_TRIGGERS,
  BACKGROUND_HELPER_TRIGGER,
  HELPER_RESULT_TRIGGER,
] as const;
// The prompt of these runs is written by the product, not the user, so it is no preview.
const SYSTEM_PROMPT_TRIGGERS: readonly string[] = [
  "created",
  "call_end",
  "cloud_agent",
  "purchase",
  "media",
  "phone_call",
] as const satisfies readonly RunTrigger[];
const TERMINAL_STATUSES = ["completed", "failed", "cancelled"] as const;

function promptSnippet(prompt: string, max = 120): string {
  const oneLine = promptForPeople(prompt).replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  return `${truncatePlainText(oneLine, max - 1)}…`;
}

type ActivityInput = {
  trigger: string;
  prompt: string;
  /** 자동 실행에 주인이 적은 글의 길이. 그 뒤에는 무엇이 바뀌었는지 봇에게 알리는 글이 붙는다. */
  routinePromptLength?: number | null;
  clientNonce?: string | null;
  sourceBlocks?: unknown;
  /** 팀 채팅에서 받은 말. 이런 작업은 보낸 메시지에도 봇이 읽는 지시가 통째로 저장된다. */
  received?: string;
  question?: string;
};

/** 보낸 메시지에 적힌 말. 글 없이 보냈으면 함께 보낸 것의 이름이다. */
function sentWords(blocks: readonly MessageBlock[]): string {
  // 회의 기록에는 봇에게 하는 말이 함께 저장된다. 대화 화면처럼 뺀다.
  for (const block of blocks.map(visibleTranscriptBlock))
    if (block.kind === "text" || block.kind === "channel_message" || block.kind === "handoff")
      return block.text;
  for (const block of blocks) {
    if (block.kind === "image" || block.kind === "file") return block.name;
    if (block.kind === "point_source") return block.label;
  }
  return "";
}

/** 자동 실행의 지시에서 주인이 적은 글. 스킬을 돌리면 절차 대신 그 이름이다. */
const routineWords = (prompt: string) => skillRunName(prompt) ?? prompt;

/**
 * 무엇을 하는 작업인지 사람이 쓴 말로. 지시(`prompt`)는 봇이 읽는 글이라 제품이 봇에게만 하는 말(이어서
 * 답하라는 말, 첨부 설명, 바깥에서 받은 내용)이 섞여 있다. 그래서 대화에서 시작한 작업은 보낸 메시지를 본다.
 */
function requestWords(run: ActivityInput, sent: readonly MessageBlock[] | undefined): string {
  if (SYSTEM_PROMPT_TRIGGERS.includes(run.trigger) || isStrategicInitiativeRun(run)) return "";
  if (run.trigger === "webhook")
    return inboundRoutineWords(run.prompt).map(routineWords).join("\n");
  if (isConversationalRun(run.trigger)) {
    if (run.received !== undefined) return run.received;
    if (sent) return sentWords(sent);
  }
  if (isConnectedPrompt(run.prompt)) return "";
  const own = promptWithoutAnswers(
    run.trigger,
    run.prompt.slice(0, run.routinePromptLength ?? undefined),
  );
  return routineWords(dueRoutineWords(own));
}

export function activityPreview(
  input: ActivityInput,
  max = 120,
): Pick<RunActivityRow, "promptSnippet" | "agentMessage"> {
  // 답을 기다리는 동안에는 서버 푸시처럼 무엇을 묻는지 보여 준다. 폰은 이 글로 알림도 띄운다.
  if (input.question)
    return { promptSnippet: promptSnippet(input.question, max), agentMessage: null };
  const parsed = MessageBlock.array().safeParse(input.sourceBlocks);
  const source = parsed.success ? parsed.data : undefined;
  if (input.trigger !== "bot_message")
    return { promptSnippet: promptSnippet(requestWords(input, source), max), agentMessage: null };
  const message = source && botMessageContext(source);
  if (!message) {
    return {
      promptSnippet: "Message from another agent",
      agentMessage: { kind: "unknown" },
    };
  }
  const name = displayName(message.fromBotName, "Another agent");
  const kind =
    message.intent === "result" || message.intent === "status" || message.intent === "fyi"
      ? "update"
      : "request";
  const label = kind === "update" ? `Update from ${name}` : `${name} asked`;
  // A peer bot writes Markdown. Its preview is one plain line, like the chat list's preview of it.
  const text = plainTextFromMarkdown(message.text);
  return {
    promptSnippet: promptSnippet(text.trim() ? `${label}: ${text}` : label, max),
    agentMessage: {
      fromBotName: displayName(message.fromBotName, ""),
      kind,
      text: promptSnippet(text, max),
    },
  };
}

export function activityNotificationsEnabled(
  groupId: string | null,
  notifyOnFinish: boolean,
): boolean {
  return groupId !== null || notifyOnFinish;
}

/** 이 본 대화이거나, 거기서 연 곁가지. 곁가지에는 본 대화를 함께 써도 늘 주인이 있다. */
const inMainChatOf = (memberUserId: string | null, sideChats = false): Prisma.ThreadWhereInput =>
  sideChats
    ? {
        OR: [
          { memberUserId, sideChatOfMessageId: null },
          { sideChatOfMessage: { thread: { memberUserId } } },
        ],
      }
    : { memberUserId };

export async function listSpaceRuns(
  prisma: PrismaClient,
  actor: Actor,
  query: RpcInput<"runs/list">,
): Promise<RunActivityRow[]> {
  const { filter, status, chats, sideChats, readQuestions } = query;
  const sectionStatuses: readonly RunStatus[] =
    filter === "active" ? ACTIVE_RUN_STATUSES : TERMINAL_STATUSES;
  if (status && !sectionStatuses.includes(status)) return [];
  const statuses = status ? [status] : [...sectionStatuses];
  const spaceOwner = await safeIsSpaceOwner(prisma, actor);
  const rows = await prisma.run.findMany({
    where: {
      spaceId: actor.spaceId,
      bot: { archivedAt: null, AND: [visibleBotWhere(actor.userId, spaceOwner)] },
      // Another member's private chat never shows up in anyone else's activity, nor a direct
      // chat the bot's current mode hides.
      // 임시 대화는 물어본 말이 다른 화면에 보이지 않도록 활동 목록에서 뺀다.
      thread: { AND: [memberVisibleWhere(actor.userId), { temporaryUntil: null }] },
      AND: [
        {
          OR: [
            { thread: { groupId: { not: null } } },
            {
              thread: inMainChatOf(null, sideChats),
              bot: { conversationMode: { not: "private" } },
            },
            { thread: inMainChatOf(actor.userId, sideChats), bot: { conversationMode: "private" } },
          ],
        },
      ],
      trigger: { notIn: [...ACTIVITY_HIDDEN_TRIGGERS] },
      status: { in: statuses },
      ...(filter === "recent"
        ? { id: { in: await latestFinishedRunPerChat(prisma, actor, statuses, spaceOwner, query) } }
        : chats
          ? {
              OR: [
                { botId: { in: chats.bots }, thread: { groupId: null } },
                { thread: { groupId: { in: chats.groups } } },
              ],
            }
          : {}),
    },
    include: {
      bot: { select: { name: true, archivedAt: true, restoredAt: true, notifyOnFinish: true } },
      task: { select: { prompt: true, routinePromptLength: true } },
      sourceMessage: { select: { blocks: true } },
      externalMessage: { select: { content: true } },
      thread: {
        select: {
          externalConversationId: true,
          reads: {
            where: { userId: actor.userId },
            select: { lastReadSeq: true, unread: true, snoozedUntil: true },
          },
          groupId: true,
          group: { select: { name: true } },
          sideChatOfMessageId: true,
        },
      },
    },
    orderBy:
      filter === "active"
        ? [{ updatedAt: "desc" }, { id: "desc" }]
        : [{ completedAt: "desc" }, { updatedAt: "desc" }, { id: "desc" }],
  });

  // 질문에는 그 작업의 주인만 답할 수 있어, 남의 질문은 읽으면 끝난 것이다.
  const evenIfRead = (row: { userId: string }) => readQuestions && row.userId === actor.userId;
  const cards = await waitingCardMessages(
    prisma,
    rows.filter(
      (row) =>
        !row.thread.externalConversationId && (row.thread.reads[0]?.unread || evenIfRead(row)),
    ),
  );
  // Later unread replies must not bring a question the member already read back to the top.
  const actionable = rows.filter((row) => {
    if (!isRunWaitingOnUser(row.status)) return true;
    const card = cards.get(row.id);
    const read = row.thread.reads[0];
    return card && (evenIfRead(row) || (read && card.seq > read.lastReadSeq));
  });
  const replies = await prisma.message.groupBy({
    by: ["runId"],
    where: { runId: { in: filter === "recent" ? rows.map((row) => row.id) : [] }, role: "bot" },
    _max: { seq: true },
  });
  const lastSeq = new Map(replies.map((reply) => [reply.runId, reply._max.seq]));
  const now = new Date();
  const isRead = (row: (typeof rows)[number]) => {
    const seq = cards.get(row.id)?.seq ?? lastSeq.get(row.id);
    // 할 말이 없어 조용히 끝난 작업은 글을 남기지 않는다. 읽을 것이 없으니 폰도 알리지 않는다.
    if (seq == null) return row.status === "completed" ? true : undefined;
    return (row.thread.reads[0]?.lastReadSeq ?? -1) >= seq;
  };
  // 미룬 대화의 새 답은 서버 푸시처럼 알리지 않는다. 묻거나 실패한 것은 알린다.
  const isSnoozed = (row: (typeof rows)[number]) =>
    row.status === "completed" && (row.thread.reads[0]?.snoozedUntil ?? now) > now;
  return actionable.map((row) => ({
    waitingMessageId: cards.get(row.id)?.id,
    runId: row.id,
    botId: row.botId,
    botName: row.bot.name,
    groupId: row.thread.groupId,
    groupName: row.thread.group ? row.thread.group.name : null,
    threadId: row.threadId,
    sideThreadId: row.thread.sideChatOfMessageId ? row.threadId : undefined,
    status: row.status as RunActivityRow["status"],
    trigger: row.trigger as RunActivityRow["trigger"],
    browserEgressRoute:
      row.userId === actor.userId &&
      (row.browserEgressRoute === "desktop" || row.browserEgressRoute === "cloud")
        ? row.browserEgressRoute
        : undefined,
    // 보관한 동안 목록에서 빠져 폰이 잊은 답이다. 되살려 다시 나타나도 새 답으로 알리지 않는다.
    notificationsEnabled:
      !(row.completedAt && row.bot.restoredAt && row.completedAt <= row.bot.restoredAt) &&
      !isSnoozed(row) &&
      activityNotificationsEnabled(row.thread.groupId, row.bot.notifyOnFinish),
    ...activityPreview({
      trigger: row.trigger,
      clientNonce: row.clientNonce,
      ...row.task,
      sourceBlocks: row.sourceMessage?.blocks,
      received: row.externalMessage?.content,
      question: cards.get(row.id)?.question,
    }),
    updatedAt: (filter === "recent" && row.completedAt
      ? row.completedAt
      : row.updatedAt
    ).toISOString(),
    unread: unreadFor(row.thread),
    read: isRead(row),
  }));
}

/**
 * Recent lists chats keyed like `activitySections`, so one busy chat must not push the others out of
 * the limit. 곁가지는 저마다 한 줄이고 따로 센다. 본 대화와 거의 함께 끝나도 폰이 둘 다 알리고, 곁가지가
 * 많아도 다른 대화를 밀어내지 않는다.
 */
async function latestFinishedRunPerChat(
  prisma: PrismaClient,
  actor: Actor,
  statuses: RunStatus[],
  spaceOwner: boolean,
  { chats, sideChats }: RpcInput<"runs/list">,
): Promise<string[]> {
  // 앱이 곁가지를 모르면 늘 거짓이라, 곁가지도 본 대화처럼 묶는다.
  const isSide = sideChats
    ? Prisma.sql`t."sideChatOfMessageId" IS NOT NULL`
    : Prisma.sql`t.id IS NULL`;
  const chat = Prisma.sql`${isSide}, COALESCE(t."groupId", CASE WHEN ${isSide} THEN t.id ELSE r."botId" END)`;
  const newest = Prisma.sql`"completedAt" DESC, "updatedAt" DESC, id DESC`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY side ORDER BY ${newest}) AS place FROM (
        SELECT DISTINCT ON (${chat}) r.id, r."completedAt", r."updatedAt", ${isSide} AS side
        FROM runs r
        JOIN threads t ON t.id = r."threadId"
        LEFT JOIN messages anchor ON ${isSide} AND anchor.id = t."sideChatOfMessageId"
        JOIN threads main ON main.id = COALESCE(anchor."threadId", t.id)
        JOIN bots b ON b.id = r."botId"
        WHERE r."spaceId" = ${actor.spaceId}
          AND b."archivedAt" IS NULL
          AND ${visibleBotSql(actor.userId, spaceOwner, "b")}
          AND (
            t."groupId" IS NOT NULL
            OR (main."memberUserId" IS NULL AND b."conversationMode" <> 'private')
            OR (main."memberUserId" = ${actor.userId} AND b."conversationMode" = 'private')
          )
          AND (t."memberUserId" IS NULL OR t."memberUserId" = ${actor.userId})
          AND t."temporaryUntil" IS NULL
          AND r.trigger NOT IN (${Prisma.join([...ACTIVITY_HIDDEN_TRIGGERS])})
          AND r.status IN (${Prisma.join(statuses)})
          ${chats ? Prisma.sql`AND ((t."groupId" IS NULL AND r."botId" = ANY(${chats.bots}::text[])) OR t."groupId" = ANY(${chats.groups}::text[]))` : Prisma.empty}
        ORDER BY ${chat}, r."completedAt" DESC, r."updatedAt" DESC, r.id DESC
      ) latest
    ) ranked
    WHERE place <= ${RECENT_LIMIT}`;
  return rows.map((row) => row.id);
}
