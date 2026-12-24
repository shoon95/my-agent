import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AssistantMessage,
  Context,
  MutableModels,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import {
  TEMPORARY_CHAT_CLAUDE_CODE_OLD_ERROR,
  TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR,
  TEMPORARY_CHAT_CLI_MODEL_ERROR,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cliModelRuntime } from "../../../cli-models/runtime.js";
import { scopedRuntimeModels } from "../../../runtime/pi/pi-runtime-scope.js";
import { inChatTurn } from "./chat-turn.test-support.js";
import { CLAUDE_CODE_PROVIDER_ID, registerClaudeCodeProvider } from "./provider.js";

const FAKE_CLI = fileURLToPath(new URL("./fake-cli.test-support.mjs", import.meta.url));
const MODEL_ID = "claude-sonnet-5";
const FLAG = "--no-session-persistence";
/** 대화에만 나온 말. 답이 끝난 뒤 어느 파일에도 없어야 한다. */
const WORD = "보랏빛고래";

const lookup = {
  name: "lookup",
  description: "Look up the weather for a city.",
  parameters: { type: "object", properties: { city: { type: "string" } } },
};
const question: Context = {
  systemPrompt: "You are a helpful bot.",
  messages: [{ role: "user", content: `${WORD} 날씨 알려 줘`, timestamp: 1 }],
  tools: [lookup],
};
const afterTool = (asked: Context, reply: AssistantMessage): Context => ({
  ...asked,
  messages: [
    ...asked.messages,
    reply,
    {
      role: "toolResult",
      toolCallId: "toolu_1",
      toolName: "lookup",
      content: [{ type: "text", text: `${WORD} 맑음` }],
      isError: false,
      timestamp: 3,
    },
  ],
});

let folder: string;
/** CLI가 쓸 수 있는 자리(홈, 임시 폴더)를 모두 담은 폴더. 가짜 CLI와 기록은 그 밖에 둔다. */
let box: string;
let sink: ReturnType<typeof createTestSink>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "rakazo-unsaved-"));
  box = join(folder, "box");
  for (const place of ["home", "tmp"]) mkdirSync(join(box, place), { recursive: true });
  vi.stubEnv("HOME", join(box, "home"));
  vi.stubEnv("TMPDIR", join(box, "tmp"));
  vi.stubEnv("RAKAZO_CLAUDE_CODE_SETUP_TOKEN", "1");
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fake-setup-token");
  sink = createTestSink();
  installLogger(createLogger({ service: "test", sinks: [sink] }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
  installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
});

/** 남은 파일. 빈 폴더는 세지 않는다. */
const filesLeft = () =>
  readdirSync(box, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name));
/** 답이 나간 뒤에 지우므로 잠깐 기다린다. */
const nothingLeft = () => vi.waitFor(() => expect(filesLeft()).toEqual([]), { timeout: 10_000 });

function fakeClaude(scenario: string) {
  const dir = mkdtempSync(join(folder, "cli-"));
  const record = join(dir, "record.json");
  writeFileSync(
    join(dir, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI}" "${scenario}" "${record}" "$@"\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH ?? ""}`);
  return {
    asked: () => existsSync(`${record}.spawned`),
    read: () =>
      JSON.parse(readFileSync(record, "utf8")) as {
        args: string[];
        env: Record<string, string>;
        frames: { type: string }[];
      },
  };
}

const provider = (persistSession?: boolean) =>
  registerClaudeCodeProvider(builtinModels(), {
    modelId: MODEL_ID,
    accessCheck: async () => undefined,
    persistSession,
  });

async function ask(models: MutableModels, context: Context, signal?: AbortSignal) {
  const model = models.getModel(CLAUDE_CODE_PROVIDER_ID, MODEL_ID)!;
  const stream = models.streamSimple(model, context, { signal, reasoning: "high" });
  for await (const _event of stream);
  return stream.result();
}

it("단계마다 대화 전체를 저장하지 않는 옵션으로 보내고, 옵션이 듣지 않아도 남은 파일을 모두 지운다", async () => {
  const models = provider(false);
  const first = fakeClaude("tool");
  const reply = await ask(models, question);
  const second = fakeClaude("reply");
  expect(await ask(models, afterTool(question, reply))).toMatchObject({ stopReason: "stop" });

  for (const { args } of [first.read(), second.read()]) {
    expect(args).toContain(FLAG);
    expect(args).not.toContain("--resume");
  }
  const { env, frames } = second.read();
  expect(frames.map(({ type }) => type)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(frames[0])).toContain(WORD);
  expect(env).toMatchObject({
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
  });
  await nothingLeft();
  // 저장하지 않은 세션을 못 찾았다는 경고도, 대화의 말도 로그에 없다.
  const log = JSON.stringify(sink.events);
  expect(log).not.toContain("session could not be found");
  expect(log).not.toContain(WORD);
});

it.each(["crash", "rate-limit", "late-error", "not-json", "incomplete-tool"])(
  "CLI가 %s로 실패해도 아무것도 남기지 않는다",
  async (scenario) => {
    const cli = fakeClaude(scenario);
    expect(await ask(provider(false), question)).toMatchObject({ stopReason: "error" });
    expect(cli.asked()).toBe(true);
    await nothingLeft();
  },
);

it.each(["취소", "시간 초과"])("답하는 도중 %s되어도 아무것도 남기지 않는다", async (how) => {
  const cancel = new AbortController();
  if (how === "시간 초과") vi.stubEnv("MODEL_STREAM_IDLE_TIMEOUT_MS", "3000");
  const cli = fakeClaude("stuck");
  const answer = ask(provider(false), question, cancel.signal);
  await vi.waitFor(() => expect(JSON.stringify(cli.read().frames)).toContain(WORD), {
    timeout: 10_000,
  });
  expect(filesLeft()).not.toEqual([]);
  if (how === "취소") cancel.abort();
  expect((await answer).stopReason).toBe(how === "취소" ? "aborted" : "error");
  await nothingLeft();
});

it("저장하지 않는 옵션을 모르는 옛 CLI에는 대화를 보내지 않고 까닭을 알린다", async () => {
  const cli = fakeClaude("old-options");
  const { errorMessage } = await ask(provider(false), question);
  expect(errorMessage).toBe(TEMPORARY_CHAT_CLAUDE_CODE_OLD_ERROR);
  expect(cli.asked()).toBe(false);
  // 보통 대화는 옵션을 쓰지 않으므로 전처럼 답한다.
  expect(await ask(provider(), question)).not.toHaveProperty("errorMessage");
});

it("setup token이 없는 서버에서는 대화를 보내지 않는다", async () => {
  vi.stubEnv("RAKAZO_CLAUDE_CODE_SETUP_TOKEN", "");
  const cli = fakeClaude("reply");
  const { errorMessage } = await ask(provider(false), question);
  expect(errorMessage).toBe(TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR);
  expect(cli.asked()).toBe(false);
});

it("건강 기록을 읽은 뒤의 단계는 보통 대화여도 이어 쓸 파일을 남기지 않는다", async () => {
  const models = provider();
  const askInChat = (context: Context) => inChatTurn(models, () => ask(models, context));
  fakeClaude("tool");
  const next = afterTool(question, await askInChat(question));
  // 요청 폴더를 치우고 나면 이어 쓸 세션 파일 하나만 남는다.
  await vi.waitFor(() => expect(filesLeft()).toHaveLength(1));
  const before = filesLeft();
  const result = next.messages.at(-1) as ToolResultMessage;
  Object.assign(result, { toolName: "use_tool", details: { ranTool: "read_phone_health" } });
  result.content = [{ type: "text", text: "48271걸음" }];
  const cli = fakeClaude("reply");
  await askInChat(next);
  expect(JSON.stringify(cli.read().frames)).toContain("48271걸음");
  await vi.waitFor(() => expect(filesLeft()).toEqual(before));
  expect(before.map((file) => readFileSync(file, "utf8")).join("")).not.toContain("48271걸음");
});

it("보통 대화의 세션을 가져가지 않고, 보통 대화는 전처럼 이어 쓴다", async () => {
  const askInChat = (context: Context, persistSession?: boolean) => {
    const models = provider(persistSession);
    return inChatTurn(models, () => ask(models, context));
  };
  fakeClaude("tool");
  const next = afterTool(question, await askInChat(question));
  const unsaved = fakeClaude("reply");
  await askInChat(next, false);
  expect(unsaved.read().args).not.toContain("--resume");
  const saved = fakeClaude("reply");
  await askInChat(next);
  expect(saved.read().args).toContain("--resume");
  expect(saved.read().args).not.toContain(FLAG);
  expect(saved.read().env).not.toHaveProperty("DISABLE_TELEMETRY");
  expect(saved.read().frames).toHaveLength(2);
});

it("임시 대화의 실행만 저장하지 않는 쪽으로 보낸다", async () => {
  const base: AgentRuntime = {
    describe: () => ({ id: "base", capabilities: {} }) as ReturnType<AgentRuntime["describe"]>,
    abort: async () => undefined,
    async *run() {
      const reply = await ask(scopedRuntimeModels() as MutableModels, question);
      yield { type: "done", text: reply.stopReason };
    },
  };
  const through = async (request: object, defaultProvider = CLAUDE_CODE_PROVIDER_ID) => {
    const cli = fakeClaude("reply");
    const prisma = {
      user: { count: async () => 1 },
      deploymentSettings: { findUnique: async () => null },
    } as unknown as PrismaClient;
    const env = { defaultProvider, defaultModel: MODEL_ID, deploymentModelConfigured: true };
    const runtime = cliModelRuntime(env, base, { prisma });
    for await (const _event of runtime.run({ runId: "run-1", ...request } as AgentRunRequest));
    return cli.read().args;
  };
  expect(await through({ omitContent: true })).toContain(FLAG);
  expect(await through({})).not.toContain(FLAG);
  // 대화를 직접 진행하는 CLI는 앞의 문을 지나와도 시작하지 않는다.
  for (const id of ["opencode-cli", "antigravity-cli", "kimi-code-cli"])
    await expect(through({ omitContent: true, model: { provider: id } }, id)).rejects.toThrow(
      TEMPORARY_CHAT_CLI_MODEL_ERROR,
    );
});
