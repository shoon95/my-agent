import { deadlineSignal } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import type { RunContext } from "../runs/assembly/run-context.js";
import { isSubagentToolExecution } from "../runs/lifecycle/run-effects.js";
import type { ToolCall, ToolHandlers } from "../runs/tools/run-tool-gate.js";
import { askPrivateAssistant } from "../runs/tools/run-tools-mail-attachments.js";
import { plainWords } from "../runs/tools/run-tools-preferences.js";
import { MIN_SAID_LETTERS } from "../tools/proactive-frequency.tool-definition.js";
import {
  PERSONAL_PLAN_ARGS_ERROR,
  PERSONAL_PLAN_FAILED,
  PERSONAL_PLAN_NOT_ASKED,
  personalPlanArgs,
  UPDATE_PERSONAL_PLAN,
} from "./personal-plan.tool-definition.js";

const PLAN_TIMEOUT_MS = 10_000;

type PlanArgs = z.infer<typeof personalPlanArgs>;

/** What a request for each setting names. Any other quote is about something else. */
const SETTING_WORDS: Partial<Record<PlanArgs["action"], RegExp>> = {
  set_interests: /관심|챙겨|앞으로|좋아|싫어|interest/i,
  set_news_topic: /소식|뉴스|기사|news/i,
  set_speaks_first:
    /먼저\s?(?:말|알|연락|챙|제안|얘기|걸)|조용|말\s?걸|알림|제안(?!서)|방해|speak|quiet|notif/i,
  set_morning_briefing: /브리핑|아침|briefing|morning/i,
};
/**
 * Turning speaking first off also cancels planned checks, so the words must ask to stop: "꺼 줘",
 * "말 걸지 마", "안 보내도 돼". Saying that alerts do not come, or went off, does not.
 */
const STOP_WORDS =
  /꺼(?:$|요|라|\s?(?:줘|주|줄|둬|두|버려))|끄(?:고|자|기)|끌(?:까|래|게)|멈[춰추출]|중지|그만|조용[히하]|방해\s?(?:금지|하지)|(?:걸|보내|하|알리|울리|챙기|띄우|오|주)지\s?(?:마|말)|안\s?\S{1,4}도\s?(?:돼|되|괜찮)|필요\s?없|\bstop\b|\boff\b|\bquiet\b|\bmute\b|(?:do not|don['’]t)\s(?:speak|talk|message|notify|send|suggest|bother)/i;
/** Asks to keep it on, in words that also stop: "끄지 마", "안 꺼도 돼", "계속 보내", "don't stop". */
const KEEP_WORDS =
  /(?:끄|꺼|멈[춰추]|그만|중지|조용)\S{0,3}\s?\S{0,2}지\s?(?:마|말|않|안)|안\s?(?:꺼|끄|끌|멈|그만|중지)|계속\s?(?:보내|알려|켜|챙겨|받)(?!지\s?(?:마|말))|(?:not|n['’]t)\s(?:turn|stop|mute|be quiet)/i;
/** Offers to have it speak first, which a question about something else that names alerts does not. */
const START_WORDS =
  /켤|켜|시작|말\s?걸|먼저\s?(?:알|연락|챙|제안|얘기)|\b(?:turn|switch)\b.*\bon\b|\b(?:start|resume)\b/i;
const stops = (words: string) => STOP_WORDS.test(words) && !KEEP_WORDS.test(words);
/** A whole message that only agrees. */
const AGREES =
  /^(?:(?:응|웅|네|넵|넹|예|그래|좋아|맞아|오케이|ㅇㅇ|ㅇㅋ|부탁해|yes|yeah|yep|ok|okay|sure)요?\s?)+(?:그렇게\s?)?(?:(?:해|바꿔|꺼|켜|넣어|추가해)\s?(?:줘|주세요)?요?)?$/i;

const turnsOff = ({ action, on, hour }: PlanArgs) =>
  action === "set_speaks_first"
    ? on === false
    : action === "set_morning_briefing" && hour === "off";
const isAboutSetting = (args: PlanArgs, words: string) =>
  (SETTING_WORDS[args.action]?.test(words) ?? true) && (!turnsOff(args) || stops(words));

/** What the owner does not want: "한빛상사 말고", "한빛상사 대신", "한빛상사로 검색하지 말고". */
const LEFT_OUT = /\S+(?:\s?(?:말고|대신(?=\s))|로\s\S+지\s?말고)/g;
/** The topic goes to a public web search, so it holds only words the owner wrote or was shown. */
const showsTopic = ({ action, text = "" }: PlanArgs, words: string) =>
  action !== "set_news_topic" ||
  plainWords(text)
    .toLowerCase()
    .split(" ")
    .every((word) => words.replace(LEFT_OUT, "").toLowerCase().includes(word));

/**
 * Whether a question changes something to this, as "7시에서 8시로" and "뉴스 말고 로봇으로" do. The
 * end of a list is not the whole of it: "축구, 주식으로" is not "주식".
 */
const changesTo = (question: string, value: string) =>
  question
    .toLowerCase()
    .split(value.toLowerCase())
    .some(
      (rest, at, parts) =>
        at > 0 && !/(?:\d|,|와|과|랑|하고)\s?$/.test(parts[at - 1]!) && /^\S?\s?으?로\s/.test(rest),
    );

/** What a question offers, without what it leaves behind: "7시로 하지 말고 8시로" offers "8시로". */
const offered = (question: string) => question.split(/말고|대신(?=\s)/).at(-1)!;

/** Whether one question names the setting and the value a yes to it would give. */
function offers(args: PlanArgs, question: string) {
  const offer = offered(question);
  // "먼저 말 걸기 말고 아침 브리핑만 끌까요?" is about the setting named last.
  const named = Object.values(SETTING_WORDS).some((words) => words.test(offer)) ? offer : question;
  if (!SETTING_WORDS[args.action]?.test(named)) return false;
  const value = plainWords(args.text ?? "");
  switch (args.action) {
    case "set_speaks_first":
      return args.on ? START_WORDS.test(offer) && !stops(offer) : stops(offer);
    case "set_morning_briefing":
      return args.hour === "off" ? stops(offer) : changesTo(offer, `${args.hour}시`);
    default:
      if (args.action === "set_interests" && !/관심|interest/i.test(named)) return false;
      // Interests are replaced whole, so the question has to show the whole new list.
      return value ? changesTo(offer, value) : /지우|지울|비우|비울|없앨/.test(offer);
  }
}

/**
 * Whether the owner wrote this in the turn, about the setting it changes. A bare yes counts for a
 * setting only as the answer to a question from the assistant that offers it, so not when it was
 * sent while the assistant was already working: which question that answers is not known.
 */
async function askedByOwner(ctx: RunContext, args: PlanArgs) {
  const { action, said = "" } = args;
  const quote = plainWords(said);
  const [started, joined] = [
    plainWords(await ctx.trust.loadOwnerWords()),
    plainWords(await ctx.trust.loadJoinedOwnerWords()),
  ];
  const written = [started, joined];
  if (written.includes(quote) && AGREES.test(plainWords(quote.replace(/[,.!~]/g, " ")))) {
    if (!SETTING_WORDS[action]) return true;
    const questions = (await ctx.trust.loadAnsweredReply()).match(/[^.!?\n]+\?/g) ?? [];
    return quote === started && questions.some((question) => offers(args, plainWords(question)));
  }
  return (
    quote.replaceAll(" ", "").length >= MIN_SAID_LETTERS &&
    written.some((words) => {
      const at = words.indexOf(quote);
      // Read the whole sentence, so a quote cannot leave out "지 마" after "끄" or "don't" before.
      const before = words.slice(0, Math.max(at, 0)).split(/[.!?]/).at(-1);
      const [rest] = words.slice(at + quote.length).split(/[.!?]/);
      return at >= 0 && isAboutSetting(args, before + quote + rest);
    }) &&
    showsTopic(args, written.join(" "))
  );
}

/**
 * Reads or changes the owner's tasks, goals and assistant settings. A main bot's turn always holds
 * other people's mail and chats, so a change has to be asked for in what the owner wrote.
 */
async function updatePersonalPlan(ctx: RunContext, call: ToolCall) {
  const input = personalPlanArgs.safeParse(call.args);
  if (!input.success) return call.finish({ error: PERSONAL_PLAN_ARGS_ERROR });
  const { said: _, ...asked } = input.data;
  if (
    isSubagentToolExecution(call.executionId) ||
    (asked.action !== "list" && !(await askedByOwner(ctx, input.data)))
  )
    return call.finish({ error: PERSONAL_PLAN_NOT_ASKED });
  try {
    const { status, content } = await askPrivateAssistant(
      ctx.deps.personalAssistantSocket!,
      "/plan",
      { account: ctx.run.userId, run: ctx.runId, ...asked },
      deadlineSignal(PLAN_TIMEOUT_MS, ctx.context.signal),
    );
    const answer = JSON.parse(String(content));
    // The service's own words for the user, such as a day that does not exist.
    if (status === 422)
      return call.finish({ error: z.object({ problem: z.string() }).parse(answer).problem });
    if (status !== 200) throw new Error("The private assistant refused");
    return call.finish(answer);
  } catch (error) {
    ctx.context.signal.throwIfAborted();
    const { code, name } = error as NodeJS.ErrnoException;
    getLogger().warn("run.personal_plan_unavailable", { "error.name": code ?? name });
    return call.finish({ error: PERSONAL_PLAN_FAILED });
  }
}

export const personalPlanTools: ToolHandlers = { [UPDATE_PERSONAL_PLAN]: updatePersonalPlan };
