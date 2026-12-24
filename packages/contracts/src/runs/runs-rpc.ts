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
          /**
           * 곁가지를 저마다 한 줄로 받는다. 없으면 본 대화를 함께 쓰는 봇의 곁가지는 빼고, 나머지는 봇마다
           * 한 줄이다. 옛 앱은 곁가지를 열 줄 모르고, 처음 보는 지난 답을 모두 새로 알린다.
           */
          sideChats: z.boolean().optional(),
          /**
           * 읽었지만 아직 답하지 않은 내 질문도 받는다. 없으면 읽지 않은 질문만 준다. 이것을 모르는 옛
           * 서버도 읽지 않은 질문만 준다.
           */
          readQuestions: z.boolean().optional(),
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
