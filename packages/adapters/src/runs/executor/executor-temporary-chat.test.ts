import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRunRequest, ConnectorTool } from "@rakazo/adapter-kit";
import {
  TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR,
  TEMPORARY_CHAT_CLI_MODEL_ERROR,
} from "@rakazo/core";
import { createLogger, createTestSink, installLogger, runWithLogContext } from "@rakazo/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cliModelRuntime } from "../../cli-models/runtime.js";
import { PiAgentRuntime } from "../../runtime/pi/pi-runtime.js";
import { CATALOG_SEARCH } from "../../tools/lazy-tool-catalog.js";
import { BUILTIN_AGENT_TOOL_NAMES, TEMPORARY_CHAT_TOOLS } from "../tools/run-tool-selection.js";
import { createRunExecutor } from "./executor.js";
import { executorDeps, fakePrisma, fakeRuntime } from "./executor.test-support.js";

/** 대화에만 나온 말. 대화 밖(알림, 로그, 기억)에서 보이면 안 된다. */
const WORD = "보랏빛고래";
const CONNECTED_APP_TOOL: ConnectorTool = {
  name: "notes_create",
  description: "Create a note",
  inputSchema: { type: "object", properties: {} },
  route: { connectorId: "composio", toolName: "notes_create" },
} as ConnectorTool;
/** 연결한 앱이 숨겨 둔 도구를 찾는 도구. find_tool의 검색어가 이리로 간다. */
const CONNECTED_APP_SEARCH = {
  ...CONNECTED_APP_TOOL,
  name: "notes_search",
  route: { connectorId: "composio", toolName: CATALOG_SEARCH },
} as ConnectorTool;

const SIDE_CHAT = { botId: null, memberUserId: "user-1", sideChatOfMessageId: "message-9" };
const TEMPORARY_CHAT = { ...SIDE_CHAT, temporaryUntil: new Date("2026-12-24T00:00:00Z") };

const MODEL_ID = "claude-sonnet-5";

type Turn = (request: AgentRunRequest) => AsyncIterable<unknown>;

const FAKE_CLAUDE = fileURLToPath(
  new URL("../../providers/cli-model/claude-code/fake-cli.test-support.mjs", import.meta.url),
);

/** 로그인한 CLI들을 가짜로 바꾼다. 말을 받는 순간 `called`에 이름을 적는다. */
function fakeClis() {
  const dir = mkdtempSync(join(tmpdir(), "rakazo-temporary-chat-"));
  const [called, record] = [join(dir, "called"), join(dir, "record.json")];
  for (const name of ["claude", "opencode", "agy", "kimi"]) {
    const run = name === "claude" ? `"${process.execPath}" "${FAKE_CLAUDE}" reply "${record}"` : "";
    const script = `[ "$1" = -p ] || [ ${name} != claude ] && echo ${name} >> "${called}"`;
    writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n${run && `exec ${run} "$@"`}\n`, {
      mode: 0o755,
    });
  }
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return {
    called: () => (existsSync(called) ? readFileSync(called, "utf8").trim().split("\n") : []),
    received: () =>
      JSON.parse(readFileSync(record, "utf8")) as { system: string; frames: object[] },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** 실제 실행기로 한 번 답하게 하고, 모델이 받은 요청과 밖으로 나간 것을 돌려준다. */
async function answerIn(
  thread: Record<string, unknown>,
  turn: Turn = async function* () {
    yield { type: "done", text: `${WORD}라고 하셨어요.` };
  },
  {
    provider = "openrouter",
    conversationMode = "shared",
    throughCli = false,
    checkpoint = undefined as string | undefined,
    locale = "ko-KR",
    trigger = "user",
  } = {},
) {
  const at = { spaceId: "space-1", userId: "user-1", botId: "bot-1", threadId: "thread-1" };
  const from = { taskId: "task-1", trigger, sourceMessageId: "message-1" };
  const run = { id: "run-1", ...at, ...from, status: "queued", leaseFence: 0, thread };
  const stored = { id: "thread-1", groupId: null, ...thread };
  const computer = { id: "computer-1", scope: "dedicated" };
  const bot = { id: "bot-1", name: "비서", notifyOnFinish: true, conversationMode, computer };
  const organization = { allowPermanentApprovals: true };
  /** 이 차례에 말을 받은 곳. 가짜마다 받는 순간 여기에 적는다. */
  const reached = new Set<string>();
  const to = (place: string, answer: unknown) =>
    vi.fn(async (_sent: unknown) => {
      reached.add(place);
      return answer;
    });
  const sql = vi.fn(async () => []);
  const prisma = fakePrisma({
    $queryRaw: sql,
    run: {
      findUnique: async () => run,
      findUniqueOrThrow: async () => run,
      findFirst: async () => ({ bot, thread: stored }),
      updateMany: async ({ data }: { data: object }) => {
        Object.assign(run, data);
        return { count: 1 };
      },
    },
    bot: { findUniqueOrThrow: async () => bot },
    externalEffect: {
      update: async () => ({}),
      // 되묻거나 서버가 꺼져 멈춘 실행이 남긴 진행 상태.
      findMany: async ({ where }: { where: { kind?: string } }) =>
        checkpoint && where.kind === "runtime_checkpoint" ? [{ result: checkpoint }] : [],
    },
    user: { findUnique: async () => ({ locale }), count: async () => 1 },
    thread: { findUniqueOrThrow: async () => stored },
    task: { findUniqueOrThrow: async () => ({ id: "task-1", prompt: WORD }) },
    // 곁가지 대화가 갈라져 나온 원래 메시지.
    message: { findUniqueOrThrow: async () => ({ id: "message-9", seq: 1, threadId: "main" }) },
    space: { findUniqueOrThrow: async () => ({ organization }) },
    spaceMember: {
      findUnique: async () => ({ id: "member-1" }),
      findMany: async () => [{ userId: "user-1" }],
    },
    deploymentSettings: {
      findUnique: async () => ({ defaultModelProvider: provider, defaultModelId: MODEL_ID }),
    },
  });
  let request: AgentRunRequest | undefined;
  const send = vi.fn(async (_message: { title: string; body: string }) => undefined);
  const ended = { continuationRunId: null };
  const finalizeRun = vi.fn(async (_input: { outcome: string; error?: string }) => ended);
  const pauseRunForInput = vi.fn(async (_input: { blocks: unknown[] }) => ended);
  const commit = vi.fn(async () => ({ id: "document-1", path: "facts.md", revision: 1 }));
  const connected = vi.fn(async function* () {
    reached.add("연결한 앱");
    yield { type: "result", data: { hits: [] } };
  });
  // 가짜를 거치지 않고 밖으로 나가는 연결은 모두 여기서 끊는다. 기억을 찾는 embedding 서버도 그렇다.
  vi.spyOn(Socket.prototype, "connect").mockImplementation(function (this: Socket) {
    reached.add("바깥 서버");
    return this.destroy(new Error("offline"));
  });
  vi.stubEnv("RAKAZO_EMBEDDING_MODEL", "vector");
  vi.stubEnv("RAKAZO_EMBEDDING_BASE_URL", "http://127.0.0.1:11434/v1");
  const note = { scope: "bot", path: "MEMORY.md", revision: 1, content: "치과 예약" };
  const adapter = (capabilities = {}) => ({ describe: () => ({ id: "fake", capabilities }) });
  const outsideMemory = {
    ...adapter({ recall: true, save: true, recallEachRun: true }),
    recall: to("바깥 기억", { ok: true, value: [] }),
  };
  const page = { url: "https://new.example", content: "" };
  const sink = createTestSink();
  installLogger(createLogger({ service: "test", sinks: [sink] }));
  const executor = createRunExecutor(
    executorDeps({
      prisma,
      deploymentModelKey: "fake-deployment-key",
      runtime: throughCli
        ? cliModelRuntime(
            { defaultProvider: provider, defaultModel: MODEL_ID, deploymentModelConfigured: true },
            new PiAgentRuntime(),
            { prisma: prisma as never },
          )
        : fakeRuntime(async function* (next: AgentRunRequest) {
            request = next;
            reached.add("답하는 모델");
            yield* turn(next);
          }),
      memory: { read: async () => ({ documents: [note] }), commit },
      memoryProviders: { resolve: async () => ({ defaultScope: "bot", provider: outsideMemory }) },
      web: { ...adapter(), search: to("웹", []), fetch: to("웹", page) },
      autoReview: { ...adapter(), review: to("검토 모델", { decision: "ask", model: "fake" }) },
      connector: {
        discoverTools: async () => [CONNECTED_APP_TOOL, CONNECTED_APP_SEARCH],
        execute: connected,
      },
      jobs: { cancel: async () => undefined, enqueue: async () => undefined },
      notifications: { send },
      events: {
        append: vi.fn(async () => undefined),
        claimSteering: async () => [],
        finalizeRun,
        pauseRunForInput,
      },
    }),
  );
  // 작업 큐가 실행마다 여는 로그 문맥.
  await runWithLogContext({}, () => executor.continueRun("run-1", "worker-1"));
  return {
    request,
    reached: [...reached].sort(),
    tools: request?.tools.map((tool) => tool.name) ?? [],
    notices: send.mock.calls.map(([message]) => message),
    outcome: finalizeRun.mock.calls[0]?.[0],
    logs: JSON.stringify(sink.events),
    card: pauseRunForInput.mock.calls[0]?.[0].blocks[0],
    commit,
    connected,
    // 이 사람의 컴퓨터를 만들기 직전에 봇과 멤버를 잠그는 조회.
    makesComputer: JSON.stringify(sql.mock.calls).includes("FOR SHARE OF b, m"),
  };
}

/** 주지 않은 도구까지 이름으로 불러 보고 거절된 이름을 모은다. */
function callEvery(names: Iterable<string>, results: Map<string, unknown>): Turn {
  return async function* (request) {
    for (const name of names)
      results.set(
        name,
        await request.executeTool!(name, { content: WORD, text: WORD }, `call-${name}`).catch(
          (error: unknown) => error,
        ),
      );
    yield { type: "done", text: "끝" };
  };
}

const opensNewSite: Turn = async function* (request) {
  await request.executeTool!("web_fetch", { url: `https://new.example/${WORD}` }, "call-1");
  yield { type: "done", text: "끝" };
};

const fails: Turn = async function* () {
  yield { type: "text", text: "잠시만요." };
  throw new Error(`모델 회사가 거절함: ${WORD}`);
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
});

describe("임시 표시가 없는 대화", () => {
  it.each([
    ["보통 대화", { botId: "bot-1" }],
    ["곁가지 대화", SIDE_CHAT],
    ["새 칸을 모르는 옛 서버가 만든 대화", { ...SIDE_CHAT, temporaryUntil: null }],
  ])("%s는 전과 같다", async (_name, thread) => {
    const { request, tools, notices } = await answerIn(thread);
    expect(tools).toEqual(
      expect.arrayContaining(["remember", "web_search", "schedule_create", "notes_create"]),
    );
    expect(request).not.toHaveProperty("omitContent");
    expect(request?.instructions).not.toContain("temporary chat");
    expect(notices).toEqual([
      expect.objectContaining({ title: "비서 finished", body: `${WORD}라고 하셨어요.` }),
    ]);
  });

  it("대화를 몇 번 비웠는지 모델 쪽에 알려, 비우기 전 세션을 잇지 않게 한다", async () => {
    const { request } = await answerIn({ botId: "bot-1", historyCompactionGeneration: 3 });
    expect(request?.threadGeneration).toBe(3);
  });

  it("실패한 까닭을 전처럼 로그에 적는다", async () => {
    expect((await answerIn(SIDE_CHAT, fails)).logs).toContain(WORD);
  });
});

describe("임시 대화", () => {
  it("읽기 도구와 되묻기만 주고 모델 기록을 끈다", async () => {
    const { request, tools } = await answerIn(TEMPORARY_CHAT);
    expect(tools.sort()).toEqual([...TEMPORARY_CHAT_TOOLS].sort());
    expect(request?.omitContent).toBe(true);
    expect(request?.instructions).toContain("This is a temporary chat.");
    expect(request?.unavailableToolReasons?.remember).toContain("temporary chat");
  });

  it("멈췄다가 이어 답할 때도 모델 기록을 끈다", async () => {
    const checkpoint = JSON.stringify({
      version: 1,
      provider: "openrouter",
      model: MODEL_ID,
      systemPrompt: "fixture",
      messages: [],
      pendingToolCallId: "call-1",
    });
    const { request } = await answerIn(TEMPORARY_CHAT, undefined, { checkpoint });
    expect(request?.turnCheckpoint).toBe(checkpoint);
    expect(request?.omitContent).toBe(true);
  });

  it("주지 않은 도구는 이름으로 불러도 모두 거절한다", async () => {
    const names = [...BUILTIN_AGENT_TOOL_NAMES, "save_memory", "forget_memory", "notes_create"];
    const blocked = names.filter((name) => !TEMPORARY_CHAT_TOOLS.has(name));
    const results = new Map<string, unknown>();
    const { commit, connected } = await answerIn(TEMPORARY_CHAT, callEvery(blocked, results));
    expect(blocked.length).toBeGreaterThan(80);
    for (const [name, result] of results)
      expect(result, name).toEqual({ error: expect.stringContaining("temporary chat") });
    expect(commit).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
  });

  it("말을 답하는 모델과 웹 도구에만 보낸다", async () => {
    const looksEverywhere: Turn = async function* (request) {
      await request.searchTools!({ query: WORD, limit: 5 });
      for (const name of TEMPORARY_CHAT_TOOLS)
        if (name !== "ask_user" && name !== "web_fetch")
          await request.executeTool!(name, { query: WORD }, `call-${name}`);
      yield* opensNewSite(request);
    };
    const { reached, card } = await answerIn(TEMPORARY_CHAT, looksEverywhere);
    expect(reached).toEqual(["답하는 모델", "웹"]);
    // 새 사이트를 열어도 되는지 검토 모델 대신 사람에게 묻는다.
    expect(card).toMatchObject({ actions: expect.anything() });
    // 보통 대화에서는 같은 차례가 이 모든 곳에 닿는다.
    expect((await answerIn({ botId: "bot-1" }, looksEverywhere)).reached).toEqual(
      ["답하는 모델", "웹", "바깥 서버", "바깥 기억", "연결한 앱", "검토 모델"].sort(),
    );
  });

  it("지워도 파일이 남는 컴퓨터를 주지 않는다", async () => {
    const options = { conversationMode: "private" };
    expect((await answerIn(SIDE_CHAT, undefined, options)).makesComputer).toBe(true);
    expect((await answerIn(TEMPORARY_CHAT, undefined, options)).makesComputer).toBe(false);
  });

  it.each([
    ["답", undefined, "ko-KR", "임시 대화에 새 소식이 있어요."],
    ["실패", fails, "ko-KR", "임시 대화에 새 소식이 있어요."],
    [
      "다른 언어를 쓰는 사람의 답",
      undefined,
      "de",
      "There is something new in your temporary chat.",
    ],
  ])("%s 알림에 대화 내용을 넣지 않는다", async (_name, turn, locale, body) => {
    const { notices, reached } = await answerIn(TEMPORARY_CHAT, turn, { locale });
    expect(reached).toEqual(["답하는 모델"]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ title: "비서", body });
    expect(JSON.stringify(notices)).not.toContain(WORD);
  });

  it.each(["user", "routine", "webhook", "follow_up", "created"])(
    "앱을 한국어로 쓰면 %s 실행에도 한국어로 쓰라고 한다",
    async (trigger) => {
      const korean = "Always write what they read in Korean";
      const told = async (locale: string) =>
        (await answerIn({}, undefined, { trigger, locale })).request?.instructions;
      expect(await told("ko")).toContain(korean);
      expect(await told("de")).toEqual(expect.not.stringContaining(korean));
    },
  );

  it("실패한 까닭은 대화에만 남기고 로그에는 적지 않는다", async () => {
    const { logs, outcome } = await answerIn(TEMPORARY_CHAT, fails);
    expect(outcome).toMatchObject({ outcome: "failed", error: expect.stringContaining(WORD) });
    expect(logs).toContain("run-1");
    expect(logs).not.toContain(WORD);
  });

  it("새 사이트를 물을 때 규칙으로 남는 항상 허용은 내놓지 않는다", async () => {
    const actions = async (thread: object) =>
      ((await answerIn({ ...thread }, opensNewSite)).card as { actions: { id: string }[] }).actions;
    expect((await actions(SIDE_CHAT)).map(({ id }) => id)).toContain("always");
    const { card, notices } = await answerIn(TEMPORARY_CHAT, opensNewSite);
    expect((card as { actions: { id: string }[] }).actions.map(({ id }) => id)).toEqual([
      "allow",
      "deny",
    ]);
    expect(card).not.toHaveProperty("anySite");
    expect(JSON.stringify(notices)).not.toContain("new.example");
  });

  describe("로그인한 CLI가 도는 서버", () => {
    let clis: ReturnType<typeof fakeClis>;
    beforeEach(() => {
      clis = fakeClis();
      vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fake-setup-token");
      vi.stubEnv("RAKAZO_CLAUDE_CODE_SETUP_TOKEN", "1");
      vi.stubEnv("PI_DEFAULT_MODEL", MODEL_ID);
      vi.stubEnv("PI_DEFAULT_CREDENTIALS", "host");
    });
    afterEach(() => clis.remove());
    const through = (provider: string, thread: object = TEMPORARY_CHAT) => {
      vi.stubEnv("PI_DEFAULT_PROVIDER", provider);
      return answerIn({ ...thread }, undefined, { provider, throughCli: true });
    };

    it("setup token으로 도는 Claude Code에만 말을 보내고, 디스크에 쓰는 지시문에는 넣지 않는다", async () => {
      const { outcome, reached } = await through("claude-code");
      expect(outcome).toMatchObject({ outcome: "completed" });
      expect(clis.called()).toEqual(["claude"]);
      expect(reached).toEqual([]);
      const { system, frames } = clis.received();
      expect(JSON.stringify(frames)).toContain(WORD);
      expect(system).toContain("This is a temporary chat.");
      expect(system).toContain("Always write what they read in Korean");
      expect(system).not.toContain(WORD);
    });

    it.each([
      ["claude-code", TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR],
      ["opencode-cli", TEMPORARY_CHAT_CLI_MODEL_ERROR],
      ["antigravity-cli", TEMPORARY_CHAT_CLI_MODEL_ERROR],
      ["kimi-code-cli", TEMPORARY_CHAT_CLI_MODEL_ERROR],
    ])("대화를 파일에 남기는 %s는 부르지 않고 까닭을 알린다", async (provider, error) => {
      vi.stubEnv("RAKAZO_CLAUDE_CODE_SETUP_TOKEN", "");
      expect((await through(provider)).outcome).toMatchObject({ outcome: "failed", error });
      expect(clis.called()).toEqual([]);
      // CLI의 실행기까지 가기 전에 거절한다.
      expect((await answerIn({ ...TEMPORARY_CHAT }, undefined, { provider })).reached).toEqual([]);
      // 같은 서버의 보통 대화는 그 CLI에 닿는다.
      await through(provider, { botId: "bot-1" });
      expect(clis.called()).toHaveLength(1);
    });
  });
});
