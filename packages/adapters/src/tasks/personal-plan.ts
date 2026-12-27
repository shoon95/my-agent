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

/** What a request for each setting names. Any other quote is about something else. */
const SETTING_WORDS: Partial<Record<z.infer<typeof personalPlanArgs>["action"], RegExp>> = {
  set_interests: /관심|챙겨|앞으로|좋아|싫어|interest/i,
  set_news_topic: /소식|뉴스|기사|news/i,
  set_speaks_first: /먼저|조용|말\s?걸|알림|제안|방해|speak|quiet|notif/i,
  set_morning_briefing: /브리핑|아침|briefing|morning/i,
};

/**
 * Whether the owner wrote this in the turn, about the setting it changes. A short quote counts only
 * as their whole message, which agrees to what the assistant just proposed to them.
 */
async function askedByOwner(
  ctx: RunContext,
  { action, said = "", text = "" }: z.infer<typeof personalPlanArgs>,
) {
  const quote = plainWords(said);
  const written = [await ctx.trust.loadOwnerWords(), await ctx.trust.loadJoinedOwnerWords()].map(
    plainWords,
  );
  if (quote.replaceAll(" ", "").length < MIN_SAID_LETTERS)
    return quote !== "" && written.includes(quote);
  if (!written.some((words) => words.includes(quote))) return false;
  if (!(SETTING_WORDS[action]?.test(quote) ?? true)) return false;
  // The topic goes to a public web search, so nothing from private mail or notes may enter it.
  const own = written.join(" ").toLowerCase();
  return (
    action !== "set_news_topic" ||
    plainWords(text)
      .toLowerCase()
      .split(" ")
      .every((word) => own.includes(word))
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
