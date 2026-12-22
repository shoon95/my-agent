import { oc } from "@orpc/contract";
import * as z from "zod";
import { RunStatus } from "../ids.js";
import { PendingApprovalsSchema } from "./pending-approvals.js";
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
  },
};
