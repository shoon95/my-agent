import * as z from "zod";
import { Id } from "../ids.js";

/** The longest space search query the server accepts, in UTF-16 units (JavaScript string length). */
export const SEARCH_QUERY_MAX_LENGTH = 200;

export const SearchHitKindSchema = z.enum(["conversation", "message", "file", "link", "routine"]);

export const SearchHitSchema = z
  .object({
    kind: SearchHitKindSchema,
    botId: Id.optional(),
    botName: z.string().optional(),
    groupId: Id.optional(),
    groupName: z.string().optional(),
    title: z.string(),
    snippet: z.string(),
    messageId: Id.optional(),
    seq: z.number().int().nonnegative().optional(),
    artifactId: Id.optional(),
    routineId: Id.optional(),
    url: z.string().optional(),
  })
  .superRefine((input, ctx) => {
    const hasBot = Boolean(input.botId);
    const hasGroup = Boolean(input.groupId);
    if (hasBot === hasGroup) {
      ctx.addIssue({
        code: "custom",
        message: "Provide exactly one of botId or groupId",
        path: ["botId"],
      });
    }
  });
export type SearchHit = z.infer<typeof SearchHitSchema>;

export const SearchQueryOutputSchema = z.object({
  hits: z.array(SearchHitSchema).max(25),
});

/** The most matches Find in chat steps through. */
export const CHAT_FIND_LIMIT = 200;

/** One chat's matching messages, newest first; `more` when older ones match too. */
export const ChatFindOutputSchema = z.object({
  messageIds: z.array(Id).max(CHAT_FIND_LIMIT),
  more: z.boolean(),
});
export type ChatFindOutput = z.infer<typeof ChatFindOutputSchema>;
