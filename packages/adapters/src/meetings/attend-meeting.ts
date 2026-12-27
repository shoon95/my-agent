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
  ATTEND_MEETING_NOT_ASKED,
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

const JOIN_WORDS = /들어|드가|참가|참여|참석|입장|\bjoin\b|\benter\b/i;
const LEAVE_WORDS =
  /나가|나와|나오|나갈|빠져|퇴장|그만|멈춰|중지|종료|끝났|끝내|\bleave\b|\bstop\b|\bend\b/i;

function meetLink(text: string) {
  const url = URL.parse(`https://${text.replace(/^https?:\/\//i, "")}`);
  return url ? googleMeetLink(url)?.url : undefined;
}
const meetLinks = (text: string) =>
  (text.match(/[\w./:?=&%#@+~-]+/g) ?? []).flatMap((word) => meetLink(word) ?? []);

/**
 * Whether the owner asked for this themselves. A main bot's turn holds other people's mail and
 * chats, so a link has to be in what the owner just wrote, or in an earlier message of theirs
 * that they now ask to join, and leaving has to be asked for in this turn's words.
 */
async function ownerAsked(ctx: RunContext, link: string | undefined) {
  const now = `${await ctx.trust.loadOwnerWords()}\n${await ctx.trust.loadJoinedOwnerWords()}`;
  if (!link) return LEAVE_WORDS.test(now);
  if (meetLinks(now).includes(link)) return true;
  if (!JOIN_WORDS.test(now)) return false;
  return (await ctx.trust.loadEarlierOwnerMessages()).flatMap(meetLinks).includes(link);
}

/** Sends the private assistant's recorder into a meeting, or takes it out. */
async function attendMeeting(ctx: RunContext, call: ToolCall) {
  const input = attendMeetingArgs.safeParse(call.args);
  if (!input.success) return call.finish({ error: ATTEND_MEETING_ARGS_ERROR });
  const { action } = input.data;
  const link = input.data.action === "join" ? meetLink(input.data.link.trim()) : undefined;
  if (action === "join" && !link) return call.finish({ error: ATTEND_MEETING_ARGS_ERROR });
  if (
    action !== "status" &&
    (isSubagentToolExecution(call.executionId) || !(await ownerAsked(ctx, link)))
  )
    return call.finish({ error: link ? ATTEND_MEETING_NOT_SENT : ATTEND_MEETING_NOT_ASKED });
  try {
    const { status, content } = await askPrivateAssistant(
      ctx.deps.personalAssistantSocket!,
      "/meeting",
      { account: ctx.run.userId, run: ctx.runId, action, link },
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
