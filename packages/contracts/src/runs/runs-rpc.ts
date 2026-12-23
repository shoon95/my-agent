import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id, RunStatus } from "../ids.js";
import {
  AnswerApprovalsInput,
  ApprovalAnswerOutcome,
  PendingApprovalsSchema,
} from "./pending-approvals.js";
import { RunActivityChatFilterSchema, RunsListOutputSchema } from "./runs.js";

export const runsRpc = {
  runs: {
    list: oc
      .input(
        z.object({
          filter: z.enum(["active", "recent"]),
          status: RunStatus.optional(),
          chats: RunActivityChatFilterSchema.optional(),
        }),
      )
      .output(RunsListOutputSchema),
    /** The approvals the caller owes an answer in this Space, across its chats. */
    approvals: oc.output(PendingApprovalsSchema),
    /** Answers several of them, one after another. One that is left out stops none of the others. */
    answerApprovals: oc
      .input(AnswerApprovalsInput)
      .output(
        z.object({ results: z.array(z.object({ messageId: Id, outcome: ApprovalAnswerOutcome })) }),
      ),
  },
};
