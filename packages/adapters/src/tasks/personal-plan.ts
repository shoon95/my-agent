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
/** Turning speaking first off also cancels planned checks, so the words must say to stop. */
const STOP_WORDS =
  /꺼|끄|끌|끔|그만|멈|중지|마(?:$|\s|요)|말아|말고|않|안\s|조용|방해|필요\s?없|stop|off|quiet|n['’]t\b/i;
/** Asks to keep it on, in words that also stop: "끄지 마", "don't stop". */
const KEEP_WORDS =
  /(?:끄|멈추|그만하|그만두|중지하|조용하)(?:지|면)\s?(?:마|말|않|안)|(?:안|not|n['’]t)\s(?:꺼|끄|끌|멈|stop|turn|quiet)/i;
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

/** The topic goes to a public web search, so it holds only words the owner wrote or was shown. */
const showsTopic = ({ action, text = "" }: PlanArgs, words: string) =>
  action !== "set_news_topic" ||
  plainWords(text)
    .toLowerCase()
    .split(" ")
    .every((word) => words.toLowerCase().includes(word));

/** Whether one question names the setting and the value a yes to it would give. */
const offers = (args: PlanArgs, question: string) =>
  isAboutSetting(args, question) &&
  showsTopic(args, question) &&
  (args.action !== "set_speaks_first" || args.on !== stops(question)) &&
  (args.action !== "set_morning_briefing" ||
    args.hour === "off" ||
    new RegExp(`(?<!\\d)${args.hour}(?!\\d)`).test(question));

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
      // Read to the end of the sentence, so a quote cannot leave out "지 마" after "끄".
      const [rest] = words.slice(at + quote.length).split(/[.!?]/);
      return at >= 0 && isAboutSetting(args, quote + rest);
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
