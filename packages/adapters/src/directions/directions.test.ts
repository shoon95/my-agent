import type { MessageBlock } from "@rakazo/contracts";
import { toolResultTaintsRun } from "@rakazo/core";
import { beforeEach, expect, it } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import { executorDeps, fakePrisma } from "../runs/executor/executor.test-support.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { partitionTools } from "../tools/builtin-tool-bridge.js";
import { runTools } from "../transit/transit.test-support.js";
import { DIRECTIONS_ARGS_ERROR, directionsTools } from "./directions.tool-definition.js";
import { directionsToolHandlers } from "./directions-tools.js";

/** 대화에 올린 단추. */
let shown: MessageBlock[] = [];
beforeEach(() => {
  shown = [];
});
const prisma = fakePrisma({
  thread: { update: async () => ({ nextMessageSeq: 2, nextEventSeq: 2, spaceId: "space-1" }) },
  run: { findUnique: async () => ({ status: "running", firstResponseAt: new Date() }) },
  message: {
    create: async ({ data }: { data: { blocks: MessageBlock[] } }) => {
      shown.push(...data.blocks);
      return { id: "message-1" };
    },
  },
  event: { create: async () => ({ seq: 1 }) },
});
const show = (args: object, trigger = "user") => {
  const run = { id: "run-1", spaceId: "space-1", threadId: "thread-1", botId: "bot-1", trigger };
  const ctx = { run, deps: executorDeps({ prisma }), secrets: ["hunter2-secret"] };
  const call = { args, finish: async (result: unknown) => result };
  return directionsToolHandlers.show_directions!(ctx as never as RunContext, call as ToolCall);
};

it("모든 서버에서 보이고, 대중교통 묶음에서 찾는다", async () => {
  const { tools, results } = await runTools([["show_directions", {}]]);
  expect(tools).toContain("show_directions");
  expect(results).toMatchObject([{ error: DIRECTIONS_ARGS_ERROR }]);
  const { listed } = partitionTools(directionsTools);
  expect(listed[0]!.description).toContain("transit:\n  show_directions");
  expect(toolResultTaintsRun("show_directions")).toBe(false);
});

it("목적지와 가는 방법을 단추로 올린다", async () => {
  expect(await show({ destination: "강남역", by: "transit" })).toEqual({ shown: true });
  // 번지와 우편번호, 전화번호는 카드 번호가 아니다.
  for (const destination of ["테헤란로 152, 06236", "약국 02-1234-5678"])
    expect(await show({ destination, by: "transit" })).toEqual({ shown: true });
  expect(shown.slice(0, 1)).toEqual([
    {
      kind: "text",
      text: expect.stringMatching(/^\[강남역\]\(https:\/\/www\.google\.com\/maps\/dir\/\?/),
      directions: { destination: "강남역", by: "transit" },
    },
  ]);
});

it("이름의 줄바꿈과 앞뒤의 방향 글자를 빼고, 단추에 보이는 이름을 그대로 지도에 넘긴다", async () => {
  await show({
    destination: " \u200b강남역\n2번\t출구☕\uFE0F ",
    by: "walking",
    from: "\u2067서울역\u2069",
  });
  const directions = { destination: "강남역 2번 출구☕", by: "walking", from: "서울역" };
  expect(shown).toMatchObject([{ directions }]);
  const { text } = shown[0] as { text: string };
  expect(text).toContain(`destination=${encodeURIComponent(directions.destination)}&`);
  expect(text).toContain(`origin=${encodeURIComponent(directions.from)}&`);
});

it("이름이 아닌 값, 봇이 쓴 주소, 비밀값은 단추로 만들지 않는다", async () => {
  const wrong = [
    { by: "transit" },
    { destination: "강남역" },
    { destination: "강남역", by: "teleport" },
    { destination: " \u200b\u202e ", by: "transit" },
    { destination: "강".repeat(101), by: "transit" },
    { destination: "강남역", from: "→", by: "transit" },
    { destination: "https://evil.example/강남역", by: "transit" },
    { destination: "강남역", from: "WWW.evil.example", by: "transit" },
    { destination: "intent://evil", by: "transit" },
    { destination: "hunter2-secret", by: "transit" },
    { destination: "카드 4111 1111 1111 1111", by: "transit" },
    { destination: "4111\t1111\n1111\t1111", by: "transit" },
    { destination: "강남역", from: "4111\u200b1111\u20601111\u202e1111", by: "transit" },
    { destination: "A\u200b4111 1111 1111 1111", by: "transit" },
    { destination: "4111 1111 1111 1111\u200b5678", by: "transit" },
    { destination: "2026\u200b4111 1111 1111 1111", by: "transit" },
    { destination: "4111 1111\u200b1111 1111", by: "transit" },
    { destination: "Station\u200bpw: abc123!", by: "transit" },
    { destination: "Office\u202ePass\u200dword: hunter2!x", by: "transit" },
    { destination: "Pass\u034fword: hunter2!x", by: "transit" },
    { destination: "Office\uFE0FPassword: hunter2!x", by: "transit" },
    { destination: "Office☕\uFE0FPassword: hunter2!x", by: "transit" },
    { destination: "A\u206011-22-123456-22", by: "transit" },
    { destination: "역 4 1 1 1-1111\u2060 11111111 5", by: "transit" },
    { destination: "비밀번호: hunter2!x", by: "transit" },
    { destination: "강남역 api_key: abcd1234efgh5678ijkl", by: "transit" },
  ];
  for (const args of wrong) expect(await show(args)).toEqual({ error: DIRECTIONS_ARGS_ERROR });
  expect(shown).toEqual([]);
});

it("대화에 글을 올리지 않는 배경 작업에서는 올렸다고 하지 않는다", async () => {
  const args = { destination: "강남역", by: "driving" };
  expect(await show(args, "tickets")).toEqual({ shown: false });
  expect(shown).toEqual([]);
});
