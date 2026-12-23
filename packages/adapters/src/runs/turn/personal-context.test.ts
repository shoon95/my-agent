import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdtemp, rm } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PERSONAL_CONTEXT_MAX_CHARS,
  PERSONAL_CONTEXT_TIMEOUT_MS,
  personalContext,
} from "./personal-context.js";

type Hold = Parameters<typeof personalContext>[0];
type Turn = Parameters<typeof personalContext>[1];

const PRIVATE = "Dinner with Sam at 7";
const cleanup: (() => Promise<unknown>)[] = [];
const sink = createTestSink();
beforeEach(() => {
  sink.events.length = 0;
  installLogger(createLogger({ service: "test", sinks: [sink] }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  installLogger(createLogger({ service: "test", level: "off", sinks: [] }));
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A stand-in for the service on a real Unix socket, and what it was asked. */
async function service(answer: RequestListener) {
  const dir = await mkdtemp(path.join(tmpdir(), "personal-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const requests: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push([req.method, req.url, JSON.parse(body)]);
    answer(req, res);
  });
  const socket = path.join(dir, "context.sock");
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { socket, requests };
}

function chiefTurn(
  socket: string | undefined,
  change: {
    trigger?: string;
    records?: object;
    started?: boolean;
    checkpoint?: string;
    chosen?: () => Promise<{ id: string } | null>;
  } = {},
) {
  const state = { tainted: false, outsideText: "" };
  const runLease = {};
  const hold = {
    deps: {
      personalAssistantSocket: socket,
      runLease,
      prisma: { bot: { findFirst: change.chosen ?? (async () => null) } },
    },
    run: { trigger: change.trigger ?? "user", userId: "user-1" },
    runId: "run-1",
    secrets: ['pa"ss-word'],
  } as unknown as Hold;
  const turn = {
    records: {
      bot: { id: "chief", name: "Chief" },
      thread: { externalConversationId: null },
      conversationThread: { groupId: null },
      nonOwnerChatRun: false,
      messagingChannelRun: false,
      ...change.records,
    },
    capabilities: { ownerStartedRun: change.started ?? true },
    prompt: { turnCheckpoint: change.checkpoint },
    connected: { context: { signal: new AbortController().signal } },
    ctx: { state, deps: hold.deps },
  } as unknown as Turn;
  return { state, runLease, read: () => personalContext(hold, turn) };
}

const reply =
  (body: string, status = 200): RequestListener =>
  (_req, res) =>
    void res.writeHead(status).end(body);

describe("personalContext", () => {
  it("adds the service's guidance and notes, and treats the notes as outside content", async () => {
    const { socket, requests } = await service(
      reply(
        JSON.stringify({ guidance: "Finish the job.", data: { plan: PRIVATE, key: 'pa"ss-word' } }),
      ),
    );
    const { read, runLease, state } = chiefTurn(socket);
    await expect(read()).resolves.toEqual({
      guidance: "Finish the job.",
      notes: JSON.stringify({ plan: PRIVATE, key: "[redacted]" }),
    });
    expect(requests).toEqual([["POST", "/turn", { account: "user-1", run: "run-1" }]]);
    expect(state).toMatchObject({ tainted: true, taintedBeyondOwnComputer: true });
    expect(state).toHaveProperty("notesInPrompt", true);
    expect(runLease).toEqual({ readOutside: true });
    expect(state.outsideText).toContain(PRIVATE.toLowerCase());
    expect(sink.events).toEqual([]);
  });

  it.each([
    ["another bot", { records: { bot: { id: "helper", name: "Helper" } } }],
    ["Chief once they chose another bot", { chosen: async () => ({ id: "helper" }) }],
    ["a routine", { trigger: "routine" }],
    ["a run someone else started", { started: false }],
    ["a group", { records: { conversationThread: { groupId: "group-1" } } }],
    ["a linked chat app", { records: { thread: { externalConversationId: "chat-1" } } }],
    ["a messaging channel", { records: { messagingChannelRun: true } }],
    ["another person's chat", { records: { nonOwnerChatRun: true } }],
    ["a resumed turn", { checkpoint: "saved" }],
  ])("never asks for %s", async (_name, change) => {
    const { socket, requests } = await service(reply(JSON.stringify({ data: PRIVATE })));
    const { read, state } = chiefTurn(socket, change);
    await expect(read()).resolves.toBeUndefined();
    expect(requests).toEqual([]);
    expect(state.tainted).toBe(false);
  });

  it("never asks when the person's choice cannot be read", async () => {
    const { socket, requests } = await service(reply("{}"));
    const chosen = () => Promise.reject(new Error("offline"));
    await expect(chiefTurn(socket, { chosen }).read()).resolves.toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("does nothing on an install without the service", async () => {
    await expect(chiefTurn(undefined).read()).resolves.toBeUndefined();
    expect(sink.events).toEqual([]);
  });

  it("goes on quietly when the service declines the run", async () => {
    const { socket } = await service(reply("{}", 403));
    await expect(chiefTurn(socket).read()).resolves.toBeUndefined();
    expect(sink.events).toEqual([]);
  });

  it.each([
    ["is not JSON", `{"data":"${PRIVATE}`, "SyntaxError"],
    ["is not an object", JSON.stringify([PRIVATE]), "ZodError"],
    ["is too long", JSON.stringify(PRIVATE.padEnd(PERSONAL_CONTEXT_MAX_CHARS)), "RangeError"],
  ])("drops a reply that %s and logs none of it", async (_name, body, kind) => {
    const { socket } = await service(reply(body));
    const { read, state } = chiefTurn(socket);
    await expect(read()).resolves.toBeUndefined();
    expect(state.tainted).toBe(false);
    expect(sink.events).toMatchObject([
      { message: "run.personal_context_unavailable", "error.name": kind },
    ]);
    expect(JSON.stringify(sink.events)).not.toContain("Dinner");
  });

  it("goes on when nothing listens on the socket", async () => {
    await expect(chiefTurn("/nonexistent/context.sock").read()).resolves.toBeUndefined();
    expect(sink.events).toMatchObject([{ "error.name": "ENOENT" }]);
  });

  it.each([
    ["never answers", () => undefined, "http.client.request.start", "ABORT_ERR"],
    [
      "stops partway through its reply",
      (_req, res) => void res.writeHead(200).write(`{"data":"${PRIVATE}`),
      "http.client.response.finish",
      "ECONNRESET",
    ],
  ] satisfies [string, RequestListener, string, string][])(
    "stops waiting when the service %s",
    async (_name, answer, reached, kind) => {
      const deadline = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
      const { socket } = await service(answer);
      const expire = () => queueMicrotask(() => deadline.abort());
      subscribe(reached, expire);
      cleanup.push(async () => unsubscribe(reached, expire));
      const { read, state } = chiefTurn(socket);
      await expect(read()).resolves.toBeUndefined();
      expect(timeout).toHaveBeenCalledWith(PERSONAL_CONTEXT_TIMEOUT_MS);
      expect(state.tainted).toBe(false);
      expect(sink.events).toMatchObject([{ "error.name": kind }]);
    },
  );
});
