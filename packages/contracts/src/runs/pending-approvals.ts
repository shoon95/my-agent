import * as z from "zod";
import { BotSchema } from "../bots/bot.js";
import { Id } from "../ids.js";
import { ThreadMessageSchema } from "../threads/thread-message.js";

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

const PendingApprovalListSchema = z.object({
  cards: z.array(PendingApprovalSchema),
  /** How many further cards the list left out. */
  more: z.number().int().nonnegative(),
});
export type PendingApprovalList = z.infer<typeof PendingApprovalListSchema>;

export const PendingApprovalsSchema = z.object({
  /** Runs paused on the caller, longest wait first. */
  waiting: PendingApprovalListSchema,
  /** Nobody answered in time and the caller can still ask for the action again, newest first. */
  expired: PendingApprovalListSchema,
});
