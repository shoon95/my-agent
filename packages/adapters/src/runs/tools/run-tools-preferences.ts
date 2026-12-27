import {
  ChatPreferencesPatchSchema,
  ChatPreferencesSchema,
  TimeZoneSchema,
} from "@rakazo/contracts";
import { deadlineSignal } from "@rakazo/core";
import { accountPreferencesChangesScope, chatPreferencesSelect } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import {
  PROACTIVE_FREQUENCY_ARGS_ERROR,
  PROACTIVE_FREQUENCY_FAILED,
  PROACTIVE_FREQUENCY_NOT_ASKED,
  proactiveFrequencyArgs,
  SET_PROACTIVE_FREQUENCY,
} from "../../tools/proactive-frequency.tool-definition.js";
import { changeUserTimezone } from "../../tools/schedule-tools.js";
import type { RunContext } from "../assembly/run-context.js";
import { isSubagentToolExecution } from "../lifecycle/run-effects.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import { askPrivateAssistant } from "./run-tools-mail-attachments.js";

const PreferencesPatchSchema = ChatPreferencesPatchSchema.extend({
  timezone: TimeZoneSchema.optional(),
  marketingEmails: z.boolean().optional(),
});

async function updatePreferences(ctx: RunContext, call: ToolCall) {
  const { deps, run, source } = ctx;
  if (!source.ownerStartedRun)
    return call.finish({ error: "Account preferences change only in a chat the user started." });
  const parsed = PreferencesPatchSchema.safeParse(call.args);
  if (!parsed.success)
    return call.finish({
      error: parsed.error.issues
        .map((issue) =>
          issue.code === "unrecognized_keys"
            ? `Unsupported account preferences: ${issue.keys.join(", ")}.`
            : `${issue.path.join(".")}: ${issue.message}`,
        )
        .join(" "),
    });
  const { timezone, marketingEmails, ...chatPreferences } = parsed.data;
  const changesChat = Object.values(chatPreferences).some((value) => value !== undefined);
  const write = timezone !== undefined || marketingEmails !== undefined || changesChat;
  if (write && isSubagentToolExecution(call.executionId))
    return call.finish({ error: "Helpers cannot change account preferences." });
  const select = {
    timezone: true,
    marketingEmailOptOutAt: true,
    ...chatPreferencesSelect,
  } as const;
  const where = { id: run.userId };
  const data = {
    ...chatPreferences,
    ...(marketingEmails === undefined
      ? {}
      : { marketingEmailOptOutAt: marketingEmails ? null : new Date() }),
  };
  if (timezone !== undefined) {
    // Routines that follow the account zone move in the same transaction as the preference changes.
    await changeUserTimezone(
      deps,
      run.userId,
      timezone,
      Object.keys(data).length ? data : undefined,
    );
  }
  const user =
    write && timezone === undefined
      ? await deps.prisma.user.update({ where, data, select })
      : await deps.prisma.user.findUniqueOrThrow({ where, select });
  if (changesChat)
    await deps.events.publishSpaceChange?.(
      accountPreferencesChangesScope(run.userId),
      "preferences",
    );
  return call.finish({
    timezone: user.timezone,
    marketingEmails: user.marketingEmailOptOutAt === null,
    ...ChatPreferencesSchema.parse(user),
  });
}

const FREQUENCY_TIMEOUT_MS = 10_000;
const ProactiveFrequency = z.object({
  before: z.string(),
  after: z.string(),
  perDay: z.number(),
});
/** What was written, whatever its spacing or how its letters are stored. */
export const plainWords = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();

/**
 * Moves how often the private assistant speaks first by one step. A main bot's turn always holds
 * other people's mail and chats, so the request itself has to be in what the owner wrote.
 */
async function setProactiveFrequency(ctx: RunContext, call: ToolCall) {
  const input = proactiveFrequencyArgs.safeParse(call.args);
  if (!input.success) return call.finish({ error: PROACTIVE_FREQUENCY_ARGS_ERROR });
  const { change, said } = input.data;
  if (
    isSubagentToolExecution(call.executionId) ||
    !plainWords(await ctx.trust.loadOwnerWords()).includes(plainWords(said))
  )
    return call.finish({ error: PROACTIVE_FREQUENCY_NOT_ASKED });
  try {
    const { content } = await askPrivateAssistant(
      ctx.deps.personalAssistantSocket!,
      "/frequency",
      { account: ctx.run.userId, run: ctx.runId, change },
      deadlineSignal(FREQUENCY_TIMEOUT_MS, ctx.context.signal),
    );
    return call.finish(ProactiveFrequency.parse(JSON.parse(String(content))));
  } catch (error) {
    ctx.context.signal.throwIfAborted();
    const { code, name } = error as NodeJS.ErrnoException;
    getLogger().warn("run.proactive_frequency_unavailable", { "error.name": code ?? name });
    return call.finish({ error: PROACTIVE_FREQUENCY_FAILED });
  }
}

/** The preferences of the user who started the run. */
export const preferenceTools: ToolHandlers = {
  update_preferences: updatePreferences,
  [SET_PROACTIVE_FREQUENCY]: setProactiveFrequency,
};
