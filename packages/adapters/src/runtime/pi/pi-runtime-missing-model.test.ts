import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { ModelAccountError } from "@rakazo/adapter-kit";
import { normalizeRunError } from "@rakazo/core";
import { expect, it } from "vitest";
import { PiAgentRuntime } from "./pi-runtime.js";

it("목록에서 빠진 모델을 고른 봇은 답 대신 모델을 바꾸라는 실패로 끝난다", async () => {
  const events: AgentRuntimeEvent[] = [];
  const run = async () => {
    for await (const event of new PiAgentRuntime().run(
      {
        botId: "bot",
        threadId: "thread",
        runId: "missing-model",
        prompt: "Hello",
        instructions: "Answer briefly.",
        history: [],
        tools: [],
        model: { provider: "anthropic", id: "claude-sonnet-4-5", apiKey: "fixture-key" },
      },
      {
        operationId: "missing-model",
        traceId: "missing-model",
        spaceId: "space",
        userId: "user",
        signal: new AbortController().signal,
      },
    ))
      events.push(event);
  };
  const failure = await run().catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ModelAccountError);
  expect(events.filter((event) => event.type === "text" || event.type === "done")).toEqual([]);
  expect(normalizeRunError((failure as Error).message)).toMatchObject({
    summary: "Your Anthropic can't run this model.",
    recovery: "model",
  });
});
