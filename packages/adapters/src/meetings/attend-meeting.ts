import { deadlineSignal } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import { googleMeetLink } from "../providers/meeting-link/google-meet/google-meet-link.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { isSubagentToolExecution } from "../runs/lifecycle/run-effects.js";
import type { ToolCall, ToolHandlers } from "../runs/tools/run-tool-gate.js";
import { askPrivateAssistant } from "../runs/tools/run-tools-mail-attachments.js";
import {
  ATTEND_MEETING,
  ATTEND_MEETING_ARGS_ERROR,
  ATTEND_MEETING_FAILED,
  ATTEND_MEETING_NOT_SENT,
  attendMeetingArgs,
} from "./attend-meeting.tool-definition.js";

/** The service gives the recorder 15 seconds to join, and 15 more to look the join up. */
const MEETING_TIMEOUT_MS = 40_000;

const MeetingAnswer = z.object({
  meeting: z
    .object({ title: z.string(), status: z.string(), problem: z.string().nullable() })
    .nullable(),
  already: z.boolean().optional(),
});

/** The Meet address of a link the owner sent in this chat, as they may have typed it. */
async function sentMeetLink(ctx: RunContext, link: string) {
  const url = URL.parse(`https://${link.trim().replace(/^https?:\/\//i, "")}`);
  const meeting = url && googleMeetLink(url);
  if (!meeting) return undefined;
  const sent = [await ctx.trust.loadOwnerWords(), ...(await ctx.trust.loadEarlierOwnerMessages())];
  const said = sent.some((text) => text.toLowerCase().includes(`meet.google.com${meeting.key}`));
  return { url: meeting.url, said };
}

/**
 * Sends the private assistant's recorder into a meeting. A main bot's turn holds other people's
 * mail and chats, so it only enters a meeting whose link the owner sent themselves.
 */
async function attendMeeting(ctx: RunContext, call: ToolCall) {
  const input = attendMeetingArgs.safeParse(call.args);
  if (!input.success) return call.finish({ error: ATTEND_MEETING_ARGS_ERROR });
  let link: string | undefined;
  if (input.data.action === "join") {
    const meeting = await sentMeetLink(ctx, input.data.link);
    if (!meeting) return call.finish({ error: ATTEND_MEETING_ARGS_ERROR });
    if (!meeting.said || isSubagentToolExecution(call.executionId))
      return call.finish({ error: ATTEND_MEETING_NOT_SENT });
    link = meeting.url;
  }
  try {
    const { status, content } = await askPrivateAssistant(
      ctx.deps.personalAssistantSocket!,
      "/meeting",
      { account: ctx.run.userId, run: ctx.runId, action: input.data.action, link },
      deadlineSignal(MEETING_TIMEOUT_MS, ctx.context.signal),
    );
    const answer = JSON.parse(String(content));
    // The service's own words for the user, such as a recorder that is not ready.
    if (status === 422)
      return call.finish({ error: z.object({ problem: z.string() }).parse(answer).problem });
    return call.finish(MeetingAnswer.parse(answer));
  } catch (error) {
    ctx.context.signal.throwIfAborted();
    const { code, name } = error as NodeJS.ErrnoException;
    getLogger().warn("run.attend_meeting_unavailable", { "error.name": code ?? name });
    return call.finish({ error: ATTEND_MEETING_FAILED });
  }
}

export const meetingAttendanceTools: ToolHandlers = { [ATTEND_MEETING]: attendMeeting };
