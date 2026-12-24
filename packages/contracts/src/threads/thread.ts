import * as z from "zod";
import { ComputerStatusSchema } from "../computers/computer.js";
import { Id } from "../ids.js";
import { RunSchema } from "../runs/runs.js";
import { GroupMemberSchema } from "../spaces/groups.js";
import { ThreadMessageSchema } from "./thread-message.js";

/** A run alert the server also pushes to phones, already filtered by the chat's mute settings. */
export const ChatAlertSchema = z.object({
  kind: z.enum(["completion", "failure", "help", "takeover"]),
  title: z.string(),
  body: z.string(),
  spaceId: Id,
  botId: Id,
  threadId: Id,
  groupId: Id.optional(),
  /** Set when the thread is a team-chat conversation's, which opens on its own page. */
  externalConversationId: Id.optional(),
  /** Set to the thread itself when it is a side chat, which opens beside the bot's chat. */
  sideThreadId: Id.optional(),
  /** The one that ends quiet hours, for every chat held back since; its chat is one of them. */
  afterQuietHours: z.literal(true).optional(),
  /** Set on that one when no device got its push, so an open desktop app shows it itself. */
  unpushed: z.literal(true).optional(),
});
export type ChatAlert = z.infer<typeof ChatAlertSchema>;

export function chatAlertNeedsAttention(kind: ChatAlert["kind"]): boolean {
  return kind === "help" || kind === "takeover" || kind === "failure";
}

/** Selected-text excerpt carried by a reply; capped so a quote stays a quote. */
export const REPLY_QUOTE_MAX_LENGTH = 2_000;

/**
 * One chat message's text. Far above anything the composer produces, but bounded so one
 * oversized send cannot dominate persistence and every viewer's markdown processing.
 */
export const THREAD_MESSAGE_TEXT_MAX_LENGTH = 100_000;

/** Whether the server accepts this text: it counts UTF-16 code units, as `string.length` does. */
export function messageTextFits(text: string): boolean {
  return text.length <= THREAD_MESSAGE_TEXT_MAX_LENGTH;
}

/** Cap an excerpt at the quote limit without splitting a surrogate pair. */
export function truncateReplyQuote(value: string): string {
  const truncated = value.slice(0, REPLY_QUOTE_MAX_LENGTH);
  const last = truncated.charCodeAt(truncated.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? truncated.slice(0, -1) : truncated;
}

export const ThreadMessagePageSchema = z.object({
  threadId: Id,
  messages: z.array(ThreadMessageSchema),
  olderCursor: z.number().int().nonnegative().nullable(),
  coveredThroughSeq: z.number().int().nonnegative().optional(),
});
export type ThreadMessagePage = z.infer<typeof ThreadMessagePageSchema>;

export const ThreadSnapshotSchema = z.object({
  threadId: Id,
  spaceId: Id.optional(),
  cursor: z.number().int().min(-1),
  messages: z.array(ThreadMessageSchema),
  olderCursor: z.number().int().nonnegative().nullable(),
  botId: Id.optional(),
  groupId: Id.optional(),
  groupName: z.string().optional(),
  members: z.array(GroupMemberSchema).optional(),
  run: RunSchema.nullable(),
  activeRuns: z.array(RunSchema).optional(),
  /** Group event delivery can lag the run's end, including after a success cleared the banner. */
  latestTerminal: RunSchema.pick({ id: true, createdAt: true, completedAt: true }).optional(),
  computer: ComputerStatusSchema.optional(),
  /** 임시 대화가 저절로 지워지는 시각. 다른 대화에서는 null이고, 옛 서버는 보내지 않는다. */
  temporaryUntil: z.iso.datetime().nullable().optional(),
});
export type ThreadSnapshot = z.infer<typeof ThreadSnapshotSchema>;

/** 한 사람이 한 공간에서 함께 열어 둘 수 있는 임시 대화의 수. 빈 대화도 센다. */
export const MAX_OPEN_TEMPORARY_CHATS = 10;
