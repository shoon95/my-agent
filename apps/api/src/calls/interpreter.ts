import { randomUUID } from "node:crypto";
import type { AgentRunRequest, AgentRuntime, SecretStore } from "@rakazo/adapter-kit";
import type { createRunExecutor } from "@rakazo/adapters";
import {
  isRetiredModelCredentialError,
  ModelConnectionGoneError,
  mainProviderReviewModel,
  PINNED_PROVIDER_NOT_CONNECTED,
  PiAgentRuntime,
  UnavailableModelForAuthError,
} from "@rakazo/adapters";
import { parseModelJson } from "@rakazo/adapters/model-json";
import type { Actor, InterpreterLanguage } from "@rakazo/contracts";
import { INTERPRETER_LANGUAGES } from "@rakazo/contracts";
import {
  ClientError,
  deadlineSignal,
  HOSTED_MODEL_CREDITS_REQUIRED_ERROR,
  MISSING_MODEL_RUN_ERROR,
  normalizeRunError,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { memberHasModelAccess, readSpacePolicy, recordUsage } from "@rakazo/db";
import * as z from "zod";
import { windowCounter } from "../http/window-counter.js";
import type { RouterContext } from "../routes/context.js";
import { interpreterInstructions, interpreterPrompt } from "./interpreter.prompt.js";

const TRANSLATIONS_PER_HOUR = 300;
const HOUR_MS = 60 * 60_000;
const TRANSLATION_TIMEOUT_MS = 20_000;
const MAX_REPLY_TOKENS = 4_096;
const replySchema = z.object({ translation: z.string().trim() });

type Scope = Pick<Actor, "userId" | "spaceId">;

interface InterpreterDeps {
  prisma: PrismaClient;
  secrets: Pick<SecretStore, "load">;
  executor: Pick<ReturnType<typeof createRunExecutor>, "resolveModel" | "resolveConnectedModel">;
  modelCreditsEnabled?: boolean;
}

/**
 * Translates one turn of a face-to-face conversation. The call has no tools, history or bot, and
 * what was said stays out of the database, logs, errors and traces.
 */
export function createInterpreter(
  deps: InterpreterDeps,
  // Its own, so that it never records sessions.
  runtime: AgentRuntime = new PiAgentRuntime(),
) {
  // Nothing translated is stored, so there are no rows to count. A restart starts the hour over.
  const translations = windowCounter(HOUR_MS);

  return async (
    actor: Actor,
    input: { from: InterpreterLanguage; to: InterpreterLanguage; text: string },
    signal?: AbortSignal,
  ): Promise<string> => {
    const scope = { userId: actor.userId, spaceId: actor.spaceId };
    if (deps.modelCreditsEnabled && !(await memberHasModelAccess(deps.prisma, scope)))
      throw new ClientError("FORBIDDEN", "An active plan is required to translate.");
    const model = await interpreterModel(deps, scope);
    signal?.throwIfAborted();
    if (translations(actor.userId) > TRANSLATIONS_PER_HOUR)
      throw new ClientError(
        "TOO_MANY_REQUESTS",
        "You've reached the limit for translations in one hour. Try again later.",
      );
    const id = `interpreter:${randomUUID()}`;
    let rejected = false;
    // Usage kinds are a fixed set; an auxiliary call like this one counts as setup.
    const onUsage: NonNullable<AgentRunRequest["onUsage"]> = async (event) => {
      rejected = event.usageSource === "provider-rejected";
      await recordUsage(deps.prisma, event, { ...scope, operationId: id, operationKind: "setup" });
    };
    const deadline = deadlineSignal(TRANSLATION_TIMEOUT_MS, signal);
    let reply = "";
    try {
      for await (const event of runtime.run(
        {
          botId: "interpreter",
          runId: id,
          threadId: id,
          model: {
            ...model,
            thinkingLevel: "off",
            maxTokens: Math.min(model.maxTokens ?? MAX_REPLY_TOKENS, MAX_REPLY_TOKENS),
          },
          instructions: interpreterInstructions(languageName(input.from), languageName(input.to)),
          prompt: interpreterPrompt(input.text),
          history: [],
          tools: [],
          allowSilentEmpty: true,
          omitContent: true,
          usageOperationKind: "setup",
          onUsage,
        },
        { ...scope, operationId: id, traceId: id, signal: deadline },
      )) {
        if (event.type === "usage" && !event.accounted) await onUsage(event);
        // The runtime answers a call to a tool it was not given and asks the model again, for as
        // long as the model keeps calling.
        if (event.type === "progress" && event.activity && !event.modelRetry) break;
        if (event.type === "done") reply = event.text ?? "";
      }
    } catch (error) {
      signal?.throwIfAborted();
      // A provider can quote what was said, and a failed call is logged with its cause. The
      // summary is one of a fixed set of sentences, so it is all that goes on from here.
      let reason: unknown = error;
      // Of the rejections, only a rate limit is tried again until the time is up.
      if (deadline.aborted) reason = rejected ? "429 Too many requests" : deadline.reason;
      const { summary } = normalizeRunError(
        reason instanceof Error ? reason.message : String(reason),
      );
      throw new ClientError("SERVICE_UNAVAILABLE", summary);
    }
    const parsed = parseModelJson(reply, replySchema);
    if (!parsed)
      throw new ClientError("SERVICE_UNAVAILABLE", "Could not translate that. Try again.");
    return parsed.translation;
  };
}

/** The small model of the member's main provider, or their main model when it has none. */
async function interpreterModel({ prisma, secrets, executor }: InterpreterDeps, scope: Scope) {
  try {
    // A model the Space's owner chose for everyone is used as it is.
    const locked = (await readSpacePolicy(prisma, scope.spaceId)).model;
    const small = locked
      ? null
      : await mainProviderReviewModel({ prisma, secretStore: secrets }, scope);
    const model = small
      ? await executor.resolveConnectedModel(
          scope,
          small.provider,
          small.modelId,
          undefined,
          // A connection whose key is gone is refused, not run on the server's key.
          true,
          "off",
          small.credentialId,
        )
      : await executor.resolveModel(scope);
    if (model.provider !== "scripted") return model;
  } catch (error) {
    if (!needsConnection(error)) throw error;
  }
  throw new ClientError("BAD_REQUEST", "Connect a model in Settings to translate.");
}

function needsConnection(error: unknown) {
  return (
    error instanceof UnavailableModelForAuthError ||
    error instanceof ModelConnectionGoneError ||
    isRetiredModelCredentialError(error) ||
    (error instanceof Error &&
      [
        MISSING_MODEL_RUN_ERROR,
        PINNED_PROVIDER_NOT_CONNECTED,
        HOSTED_MODEL_CREDITS_REQUIRED_ERROR,
      ].includes(error.message))
  );
}

function languageName(language: InterpreterLanguage) {
  return `${INTERPRETER_LANGUAGES[language]} (${language})`;
}

export function interpreterRoutes({ authed, deps }: RouterContext) {
  return {
    interpreter: {
      translate: authed.interpreter.translate.handler(async ({ input, context }) => {
        if (!deps.interpreter)
          throw new ClientError("SERVICE_UNAVAILABLE", "Translation is unavailable.");
        return { translation: await deps.interpreter(context.actor, input, context.signal) };
      }),
    },
  };
}
