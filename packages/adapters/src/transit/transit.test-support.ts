import type { Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { createRunExecutor } from "../runs/executor/executor.js";
import { executorDeps, fakePrisma, fakeRuntime } from "../runs/executor/executor.test-support.js";

export const KEY = "secret/key+1==";
const realFetch = globalThis.fetch;

export type Answer = { status?: number; location?: string; body: string } | "hang" | undefined;

/**
 * 도착 정보 서비스를 대신하는 서버. 받은 주소를 `asked`에 적고 `answer`대로 답한다. `answer`가 비면
 * 연결을 끊고, "hang"이면 답하지 않는다. 시계는 19:40(서울)에서 시작한다.
 */
export function fakeTransitService() {
  const service = { asked: [] as URL[], answer: (_url: URL): Answer => undefined };
  let server: Server;
  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(`http:/${request.url}`);
      service.asked.push(url);
      const answer = service.answer(url);
      if (answer === "hang") return;
      if (!answer) return response.destroy();
      const { status = 200, location, body } = answer;
      response.writeHead(status, location ? { location } : {}).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  beforeEach(() => {
    service.asked = [];
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T19:40:00+09:00") });
    const { port } = server.address() as AddressInfo;
    vi.stubGlobal("fetch", (url: URL, init: RequestInit) =>
      realFetch(`http://127.0.0.1:${port}/${url.host}${url.pathname}${url.search}`, init),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
  });
  return service;
}

export const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

export type Call = [tool: string, args: Record<string, unknown>];
type Result = { error?: string; trains?: { arrives_in_seconds?: number }[] };

/** 실행 하나를 끝까지 돌리며 도구를 차례로 부른다. 도구 결과와 로그에 키가 있으면 실패한다. */
export async function runTools(
  calls: Call[],
  { env = {} as Record<string, string>, bot: settings = {}, between = () => {} } = {},
) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const sink = createTestSink();
  installLogger(createLogger({ service: "test", sinks: [sink] }));
  const thread = { id: "thread-1", groupId: null, botId: "bot-1" };
  const at = { spaceId: "space-1", userId: "user-1", botId: "bot-1", threadId: "thread-1" };
  const from = { taskId: "task-1", trigger: "user", sourceMessageId: "message-1" };
  const row = { id: "run-1", ...at, ...from, status: "queued", leaseFence: 0, thread };
  const computer = { id: "computer-1", scope: "dedicated" };
  const bot = { id: "bot-1", name: "비서", conversationMode: "shared", computer, ...settings };
  const prisma = fakePrisma({
    run: {
      findUnique: async () => row,
      findUniqueOrThrow: async () => row,
      findFirst: async () => ({ bot, thread }),
      updateMany: async ({ data }: { data: object }) => {
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    bot: { findUniqueOrThrow: async () => bot },
    thread: { findUniqueOrThrow: async () => thread },
    task: { findUniqueOrThrow: async () => ({ id: "task-1", prompt: "언제 와?" }) },
    externalEffect: {
      create: async ({ data }: { data: object }) => ({ id: "effect-1", ...data }),
      updateMany: async () => ({ count: 1 }),
    },
    space: { findUniqueOrThrow: async () => ({ organization: {} }) },
    spaceMember: { findUnique: async () => ({ id: "member-1" }) },
    deploymentSettings: {
      findUnique: async () => ({ defaultModelProvider: "openrouter", defaultModelId: "model" }),
    },
  });
  let request: AgentRunRequest | undefined;
  const results: Result[] = [];
  const executor = createRunExecutor(
    executorDeps({
      prisma,
      deploymentModelKey: "fake-deployment-key",
      runtime: fakeRuntime(async function* (next: AgentRunRequest) {
        request = next;
        for (const [index, [tool, args]] of calls.entries()) {
          results.push((await next.executeTool!(tool, args, `call-${index}`)) as Result);
          between();
        }
        yield { type: "done", text: "끝" };
      }),
      connector: { discoverTools: async () => [] },
      events: {
        append: async () => undefined,
        claimSteering: async () => [],
        finalizeRun: async () => ({ continuationRunId: null }),
      },
    }),
  );
  await executor.continueRun("run-1", "worker-1");
  const logs = JSON.stringify(sink.events);
  for (const leaked of [KEY, encodeURIComponent(KEY)])
    expect(JSON.stringify(results) + logs).not.toContain(leaked);
  return { results, logs, tools: JSON.stringify(request!.tools) };
}
