import { AsyncLocalStorage } from "node:async_hooks";
import type { Models } from "@earendil-works/pi-ai";
import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";

/** The chat a turn answers, as it was when the turn started. */
export interface TurnChat {
  threadId: string;
  /** See AgentRunRequest.threadGeneration. */
  generation: number;
}

const runtimeScope = new AsyncLocalStorage<{ models: Models; chat?: TurnChat }>();

export function scopedRuntimeModels(): Models | undefined {
  return runtimeScope.getStore()?.models;
}

/** Undefined for a side call, such as a summary: it asks one question and nothing continues it. */
export function scopedTurnChat(): TurnChat | undefined {
  return runtimeScope.getStore()?.chat;
}

function turnChat({ threadId, threadGeneration }: AgentRunRequest): TurnChat | undefined {
  return threadGeneration === undefined ? undefined : { threadId, generation: threadGeneration };
}

/** Keep model selection and side calls inside the runtime's own provider configuration. */
export function withRuntimeModels(runtime: AgentRuntime, models: Models): AgentRuntime {
  return {
    describe: () => runtime.describe(),
    abort: (runId) => runtime.abort(runId),
    async *run(request, context) {
      const scope = { models, chat: turnChat(request) };
      const iterator = runtimeScope.run(scope, () =>
        runtime.run(request, context)[Symbol.asyncIterator](),
      );
      try {
        for (;;) {
          const next = await runtimeScope.run(scope, () => iterator.next());
          if (next.done) return;
          yield next.value;
        }
      } finally {
        await runtimeScope.run(scope, () => iterator.return?.());
      }
    },
  };
}
