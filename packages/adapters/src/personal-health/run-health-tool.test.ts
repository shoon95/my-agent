import type { HealthDay } from "@rakazo/contracts";
import { HealthActions } from "@rakazo/contracts";
import { toolResultTaintsRun } from "@rakazo/core";
import { expect, it, vi } from "vitest";
import { healthAnswer, macAppOutcome } from "../personal-calendar/run-mac-app-tool.js";
import { READ_ONLY_AGENT_TOOLS } from "../runs/tools/run-tool-selection.js";
import { keptToolResult, keptTurnTranscript } from "../runs/turn/tool-step-calls.js";
import { serializeTurnCheckpoint, withoutSavedToolEvidence } from "../runs/turn/turn-checkpoint.js";
import { readTurnTranscript } from "../runtime/pi/pi-runtime-transcript.js";
import { useToolAgentTool } from "../runtime/pi/tools/pi-runtime-use-tool.js";
import { READ_PHONE_HEALTH } from "./personal-health.tool-definition.js";

const name = READ_PHONE_HEALTH;
const persistEffectResult = vi.fn(async (_result: unknown) => true);
const read = (days: HealthDay[]) =>
  healthAnswer({ name, args: {}, persistEffectResult } as never, days);

it("gives the bot each day, telling no record from zero and from not allowed", async () => {
  const both = [
    { date: "2026-12-23", steps: 0, sleepMinutes: null },
    { date: "2026-12-24", steps: 7213, sleepMinutes: 432 },
  ];
  expect(await read(both)).toEqual({ status: "ok", days: both });
  const walked = [{ date: "2026-12-24", steps: null }];
  expect(await read(walked)).toEqual({
    status: "ok",
    days: walked,
    notAllowed: ["sleepMinutes"],
    note: expect.stringMatching(/not allowed.*once.*Health Connect/),
  });
});

it("keeps the numbers in no record of the run", async () => {
  const answer = await read([{ date: "2026-12-24", steps: 48271, sleepMinutes: 432 }]);
  expect(JSON.stringify(answer)).toContain("48271");
  expect(persistEffectResult).toHaveBeenCalled();
  expect(JSON.stringify(persistEffectResult.mock.calls)).not.toContain("48271");
  // A run that lost its lease could not note the read, so it gets no numbers either.
  persistEffectResult.mockResolvedValueOnce(false);
  const late = await read([{ date: "2026-12-24", steps: 48271, sleepMinutes: 432 }]);
  expect(late).toMatchObject({ error: expect.any(String) });

  const result = {
    content: [{ type: "text" as const, text: JSON.stringify(answer) }],
    details: answer,
  };
  expect(keptToolResult({ name, result } as never, [])).toBeUndefined();
  const saved = (toolName: string, sent: object) =>
    JSON.stringify(withoutSavedToolEvidence({ role: "toolResult", toolName, ...sent } as never));
  expect(saved(name, result)).not.toContain("48271");
  // The bot reaches it through use_tool, whose own name the saved message carries.
  const tool = { name, parameters: { type: "object" }, execute: async () => result };
  const wrapper = useToolAgentTool(
    {} as never,
    new Map([[name, tool as never]]),
    new Map(),
    {} as never,
  );
  const sent = await wrapper.execute("call", { name, arguments: { days: 1 } });
  expect(sent.content).toEqual(result.content);
  expect(saved("use_tool", sent)).not.toContain("48271");
  expect(saved("use_tool", result)).toContain("48271");

  // The model's own thinking can repeat them, in a turn that waits as in one that is over.
  const args = { name, arguments: { days: 1 } };
  const messages = [
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "They walked 48271 steps." },
        { type: "toolCall", id: "call", name: "use_tool", arguments: args },
      ],
    },
    { role: "toolResult", toolCallId: "call", toolName: "use_tool", ...sent },
    { role: "assistant", content: [{ type: "text", text: "A good walk." }] },
  ];
  expect(serializeTurnCheckpoint({ messages } as never)).not.toContain("48271");
  const turn = JSON.stringify({ version: 1, represents: [], messages });
  expect(readTurnTranscript(turn)).toBeDefined();
  expect(keptTurnTranscript(turn, [])).toBeUndefined();
});

it("says how the owner can allow it after a refusal", () => {
  const refused = { status: "denied", detail: "health_refused" } as const;
  expect(macAppOutcome({} as never, { action: name } as never, refused)).toMatchObject({
    status: "denied",
    error: expect.stringMatching(/once.*Health Connect.*Settings.*in this reply/),
  });
});

it("is a read without a card that leaves the run untainted, for 30 whole days at most", () => {
  expect(READ_ONLY_AGENT_TOOLS.has(name)).toBe(true);
  expect(toolResultTaintsRun(name)).toBe(false);
  const accepts = (days: number) => HealthActions[name].safeParse({ days }).success;
  expect([0, 1, 1.5, 30, 31].map(accepts)).toEqual([false, true, false, true, false]);
});
