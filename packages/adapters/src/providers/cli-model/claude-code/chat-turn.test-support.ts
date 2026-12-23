import type { Models } from "@earendil-works/pi-ai";
import type { AdapterContext, AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import { withRuntimeModels } from "../../../runtime/pi/pi-runtime-scope.js";

/** Runs `step` as a step of a chat's turn. Only such a step leaves a session to continue. */
export async function inChatTurn<T>(
  models: Models,
  step: () => Promise<T>,
  chat: Pick<AgentRunRequest, "threadId" | "threadGeneration"> = {
    threadId: "thread-1",
    threadGeneration: 0,
  },
): Promise<T> {
  let result!: T;
  const runtime = {
    async *run() {
      result = await step();
      yield* [];
    },
  } as unknown as AgentRuntime;
  const turn = withRuntimeModels(runtime, models);
  for await (const _event of turn.run(chat as AgentRunRequest, {} as AdapterContext));
  return result;
}
