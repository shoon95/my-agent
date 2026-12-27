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

// Words that ask for it, not ones that only hold the same letters, as in "만들어 줘" or "들어온 메일".
const JOIN_WORDS =
  /(?<!만)들어(?:가(?!지)|와|갈|올래|오세)|(?:참가|참여|참석|입장)\s?(?:해|하자|부탁|시켜)|(?<!(?:not|n't) )\b(?:join|enter)\b/i;
const LEAVE_WORDS =
  /나가(?!지)|나와|나오세|나올래|빠져(?!나)|퇴장\s?(?:해|하자|부탁|시켜)|그만(?!두지)|멈춰|중지해|종료해|끝내(?!지)|(?<!(?:not|n't) )\b(?:leave|stop)\b/i;
// A question about the meeting is not a request, unless it asks the bot to do it. Between "들어가서"
// and "줄래" only what the bot does there may come, not what others did, as in "들어와서 발표했는지".
const THERE =
  "(?:(?:회의|내용|대신|좀|같이|전부|다|잘)\\S*\\s)*(?:녹화|녹음|기록|정리|요약|메모|적어|받아\\s?적|들어)\\S*\\s?";
const favor = (verbs: string, will: string) =>
  new RegExp(
    `(?:${verbs})(?:서\\s${THERE}|\\s?)(?:줘|줄래|줄\\s?수(?!\\s?있(?:다|냐[고는]|는지|을지|었))|주세|주실\\s?[수래]|주시겠|주시면\\s?(?:안|좋|고맙|감사))|(?:${will})\\s?래|\\b(?:can|could|please)\\b`,
    "i",
  );
const JOIN_FAVOR = favor("(?<!만)들어(?:가|와)|(?:참가|참여|참석|입장)\\s?해", "들어[갈올]");
const LEAVE_FAVOR = favor(
  "나가|나와|빠져|멈춰|끝내|(?:퇴장|중지|종료|그만)\\s?해",
  "나[갈올]|빠질",
);
const asks = (words: RegExp, favors: RegExp, text: string) =>
  (text.match(/[^.!?\n]+\??/g) ?? []).some(
    (sentence) => words.test(sentence) && (!sentence.endsWith("?") || favors.test(sentence)),
  );

function meetLink(text: string) {
  const url = URL.parse(`https://${text.replace(/^https?:\/\//i, "")}`);
  return url ? googleMeetLink(url)?.url : undefined;
}
/** The Meet addresses written in a message, whatever is written right before or after them. */
const meetLinks = (text: string) =>
  Array.from(
    text.matchAll(
      /(?:https?:\/\/|(?<![\p{L}\p{N}.@/_-]))(meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3})(?![a-z0-9_-]|\/[a-z0-9])/giu,
    ),
    ([, address]) => meetLink(address!),
  );

/**
 * Whether the owner asked for this themselves. A main bot's turn holds other people's mail and
 * chats, so a link has to be in what the owner just wrote, or in an earlier message of theirs
 * that they now ask to join, and leaving has to be asked for in this turn's words.
 */
async function ownerAsked(ctx: RunContext, link: string | undefined) {
  const now = `${await ctx.trust.loadOwnerWords()}\n${await ctx.trust.loadJoinedOwnerWords()}`;
  if (!link) return asks(LEAVE_WORDS, LEAVE_FAVOR, now);
  if (meetLinks(now).includes(link)) return true;
  if (!asks(JOIN_WORDS, JOIN_FAVOR, now)) return false;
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
