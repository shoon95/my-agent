import * as z from "zod";
import { BotSchema } from "../bots/bot.js";
import { Id } from "../ids.js";
import { ThreadMessageSchema } from "../threads/thread-message.js";
import { chatTarget } from "../threads/thread-send.js";

/** Cards each list holds, and so the most that one press can answer. */
export const PENDING_APPROVALS_MAX = 50;

/** An approval card outside its chat, with what it takes to show it, open it and answer it. */
const PendingApprovalSchema = z.object({
  bot: BotSchema.pick({ id: true, name: true, color: true, avatarSet: true }),
  /** Where the card is, and so where it is answered. */
  chat: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bot"), sideThreadId: Id.optional() }),
    z.object({ kind: z.literal("group"), groupId: Id, name: z.string() }),
    z.object({
      kind: z.literal("external"),
      externalConversationId: Id,
      name: z.string().nullable(),
    }),
  ]),
  /** The card as its chat shows it, without the message's other blocks. */
  message: ThreadMessageSchema,
});
export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

const WaitingApprovalSchema = PendingApprovalSchema.extend({
  /** Stands for what the card shows and would run; sent back when several cards are answered. */
  digest: z.string(),
  /** Whether Allow can be pressed once for this card and others. Deny always can. */
  together: z.boolean(),
});
export type WaitingApproval = z.infer<typeof WaitingApprovalSchema>;

/** How many further cards the list left out. */
const more = z.number().int().nonnegative();
export const PendingApprovalsSchema = z.object({
  /** Runs paused on the caller, longest wait first. */
  waiting: z.object({
    cards: z.array(WaitingApprovalSchema),
    more,
    /** The runs of those further cards, for a count that also has other lists. */
    moreRunIds: z.array(Id).optional(),
  }),
  /** Nobody answered in time and the caller can still ask for the action again, newest first. */
  expired: z.object({ cards: z.array(PendingApprovalSchema), more }),
});
export type PendingApprovals = z.infer<typeof PendingApprovalsSchema>;

/** One press for several waiting cards. Always allow and edits are given on one card at a time. */
export const AnswerApprovalsInput = z.object({
  answer: z.enum(["allow", "deny"]),
  cards: z
    .array(
      z.object({
        /** Where the card is answered on its own. */
        target: z.union([chatTarget, z.object({ externalConversationId: Id })]),
        runId: Id,
        messageId: Id,
        digest: z.string(),
      }),
    )
    .min(1)
    .max(PENDING_APPROVALS_MAX),
});
export type AnswerApprovalsInput = z.infer<typeof AnswerApprovalsInput>;

/**
 * What became of one card. `done` took the answer. `changed` no longer matches its digest and
 * `single` is allowed only on its own; both still wait. `settled` no longer waits for the caller,
 * `missing` is in a chat the caller cannot open, and `failed` can be tried again.
 */
export const ApprovalAnswerOutcome = z.enum([
  "done",
  "changed",
  "single",
  "settled",
  "missing",
  "failed",
]);
export type ApprovalAnswerOutcome = z.infer<typeof ApprovalAnswerOutcome>;
