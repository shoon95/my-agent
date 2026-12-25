import * as z from "zod";
import { ZonedQuietHoursSchema } from "../account/preferences.js";
import { Id, IsoDate, RunStatus } from "../ids.js";

/** The computer provider refused a request at its own rate limit; the run tells the user to wait. */
export const COMPUTER_RATE_LIMIT_ERROR = "Too many computer requests. Try again later.";

/** The organization spent this period's computer allowance; computers start again at renewal. */
export const COMPUTER_ALLOWANCE_USED_ERROR = "No computer hours left.";

/** The deployment's computer provider account cannot start computers, such as when it is unpaid. */
export const COMPUTER_PROVIDER_UNAVAILABLE_ERROR =
  "Computers are unavailable right now. Try again later.";

/** A running computer did not answer a request; its work may or may not have happened. */
export const COMPUTER_UNRESPONSIVE_ERROR = "The computer stopped responding. Try again.";

/** The computer did not start or could not be set up; a later start may work. */
export const COMPUTER_START_FAILED_ERROR = "The computer did not start. Try again.";

/** The computer's system can no longer run programs; only Recover rebuilds it. */
export const COMPUTER_DAMAGED_ERROR =
  "This computer's system is damaged. Recover the computer to rebuild it.";

/** The computer is isolated until its owner recovers it; nothing starts it before then. */
export const COMPUTER_RECOVERY_REQUIRED_ERROR =
  "This computer stopped working. Recover the computer to rebuild it.";

/** The stopped computer's disk outgrew every machine the provider can start it on. */
export const COMPUTER_DISK_TOO_LARGE_ERROR =
  "This computer's files are too large for it to start. Recover the computer to start again from its last save.";

/** Whether an error says the computer hours are spent, which only a plan change can fix. */
export function isComputerAllowanceUsed(message: string | null | undefined): boolean {
  return message?.startsWith(COMPUTER_ALLOWANCE_USED_ERROR) ?? false;
}

export const RUN_TRIGGERS = [
  "user",
  "routine",
  "resume",
  "follow_up",
  "reaction",
  "call_end",
  "spawn",
  "skill",
  "bot_message",
  "webhook",
  "messaging",
  "cloud_agent",
  "purchase",
  "media",
  "phone_call",
  "created",
  "tickets",
  "helper",
  "helper_result",
] as const;
export const RunTriggerSchema = z.enum(RUN_TRIGGERS);
export type RunTrigger = z.infer<typeof RunTriggerSchema>;

/**
 * Whose problem a failed run is. Every kind except "output" is the user's provider account,
 * key, plan or model choice; "output" is a model that returned nothing usable.
 */
export const RUN_ERROR_KINDS = [
  "key",
  "credit",
  "spending",
  "rate",
  "auth",
  "access",
  "model",
  "context",
  "output",
] as const;
export type RunErrorKind = (typeof RUN_ERROR_KINDS)[number];

/** A limit that resets later than this is a quota to wait out, not a rate limit to retry. */
const PROVIDER_QUOTA_MIN_RESET_MS = 60 * 60_000;
const MAX_DATE_TIMESTAMP_MS = 8_640_000_000_000_000;

/**
 * Read reset fields from provider errors or headers copied by gateways. Gateways
 * copy the response's `X-RateLimit-Reset` (an epoch in seconds or milliseconds) or `Retry-After`
 * (seconds) headers into the error body, which is all a model runtime passes on.
 */
export function providerRateLimitResetAt(text: string, now = Date.now()): number | undefined {
  const epoch = text.match(
    /\b(?:x-ratelimit-reset|resets?_at)\\?"?\s*[:=]\s*\\?"?(\d{10,13})(?!\d)/i,
  )?.[1];
  const delay = text.match(
    /\b(?:retry-after|resets_in_seconds|reset_after_seconds)\\?"?\s*[:=]\s*\\?"?(\d+)(?![\d.])/i,
  )?.[1];
  const resetAt = epoch
    ? Number(epoch) * (epoch.length > 10 ? 1 : 1000)
    : delay
      ? now + Number(delay) * 1000
      : undefined;
  return resetAt !== undefined && Math.abs(resetAt) <= MAX_DATE_TIMESTAMP_MS && resetAt > now
    ? resetAt
    : undefined;
}

/** A retiring model server can request another instance without returning an HTTP status. */
export function isDrainingModelInstance(text: string): boolean {
  return /instance is draining[;,.:]? retry against the next instance/i.test(text);
}

export function providerQuotaResetAt(text: string, now = Date.now()): number | undefined {
  const resetAt = providerRateLimitResetAt(text, now);
  return resetAt !== undefined && resetAt - now > PROVIDER_QUOTA_MIN_RESET_MS ? resetAt : undefined;
}

export const RoutineRunSchema = z.object({
  id: Id,
  botId: Id,
  groupId: Id.nullable(),
  status: RunStatus,
  error: z.string().nullable(),
  createdAt: IsoDate,
  startedAt: IsoDate.nullable(),
  /** When a scheduled run that started well after its time was due; null otherwise. */
  lateSince: IsoDate.nullable(),
  completedAt: IsoDate.nullable(),
  messageId: Id.nullable(),
});
export type RoutineRun = z.infer<typeof RoutineRunSchema>;

export const RoutineRunCursorSchema = z.object({ id: Id, createdAt: IsoDate });
export type RoutineRunCursor = z.infer<typeof RoutineRunCursorSchema>;
/** Runs per history page; the first page a screen shows is shorter. */
export const ROUTINE_HISTORY_PAGE_SIZE = 20;
export const ROUTINE_HISTORY_FIRST_PAGE_SIZE = 5;
export const RoutineHistorySchema = z.object({
  runs: z.array(RoutineRunSchema),
  nextCursor: RoutineRunCursorSchema.nullable(),
});
export type RoutineHistory = z.infer<typeof RoutineHistorySchema>;

export const RunActivityChatFilterSchema = z.object({
  bots: z.array(Id),
  groups: z.array(Id),
});

const RunActivityRowSchema = z.object({
  waitingMessageId: Id.optional(),
  runId: Id,
  botId: Id,
  botName: z.string(),
  groupId: Id.nullable(),
  groupName: z.string().nullable(),
  threadId: Id,
  /** 봇의 본 대화가 아니라 곁가지에서 돈 작업이면 그 곁가지. 옛 서버는 보내지 않는다. */
  sideThreadId: Id.optional(),
  status: RunStatus,
  trigger: RunTriggerSchema,
  browserEgressRoute: z.enum(["desktop", "cloud"]).optional(),
  notificationsEnabled: z.boolean(),
  promptSnippet: z.string(),
  agentMessage: z
    .discriminatedUnion("kind", [
      z.strictObject({
        fromBotName: z.string(),
        kind: z.enum(["update", "request"]),
        text: z.string().max(120),
      }),
      z.strictObject({ kind: z.literal("unknown") }),
    ])
    .nullable(),
  updatedAt: z.string(),
  /** The caller has something unread in this chat. Older servers omit it. */
  unread: z.boolean().optional(),
  /**
   * 이 작업의 마지막 답이나 질문까지 읽었는지. 할 말 없이 끝났으면 읽을 것이 없으므로 참이다. 실패하거나
   * 아직 하는 중이라 그런 글이 없거나, 옛 서버면 보내지 않는다.
   */
  read: z.boolean().optional(),
});
export type RunActivityRow = z.infer<typeof RunActivityRowSchema>;

export const RunsListOutputSchema = z.object({
  runs: z.array(RunActivityRowSchema),
  /** The caller's own, for a phone that notifies from this list. Older servers omit it. */
  quietHours: ZonedQuietHoursSchema.nullable().optional(),
  /** 곁가지가 저마다 한 줄로 들어 있다. 폰은 처음 받은 곁가지의 지난 답을 알리지 않는다. 옛 서버는 보내지 않는다. */
  sideChats: z.boolean().optional(),
});
export type RunsListOutput = z.infer<typeof RunsListOutputSchema>;

export const RunSchema = z.object({
  id: Id,
  userId: Id.optional(),
  botId: Id,
  threadId: Id,
  taskId: Id,
  status: RunStatus,
  trigger: RunTriggerSchema,
  routineId: Id.nullable(),
  routineName: z.string().nullable().optional(),
  modelProvider: z.string().nullable(),
  modelId: z.string().nullable(),
  error: z.string().nullable(),
  /** The worker confirmed that this failure can start a fresh reply. */
  retryable: z.boolean().optional(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Run = z.infer<typeof RunSchema>;
