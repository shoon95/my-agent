import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorRequest, ModelEmulatorResponse } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseAvailable = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";
const NOTE = "Dinner with Sam at 7";
const GUIDANCE = "Finish what the person asked for.";

/** Every note a request or a stored row carries; each turn's note has its own number. */
function notesIn(value: unknown) {
  return JSON.stringify(value ?? null).match(new RegExp(`${NOTE} #\\d+`, "g")) ?? [];
}

/** A request's text by role, so a note is seen where the model reads it. */
function textOf(request: ModelEmulatorRequest | undefined, ...roles: string[]) {
  return JSON.stringify(request?.messages.filter((message) => roles.includes(message.role)));
}

describe.skipIf(!databaseAvailable)("private assistant context", () => {
  it("reaches only the main bot's own turn as data, is never kept, and never blocks a reply", async () => {
    const answers = (...responses: ModelEmulatorResponse[]) =>
      responses.map((response) => ({ expect: () => undefined, response }));
    const call = (name: string, args: Record<string, unknown>) =>
      ({ type: "tool", id: name, name, arguments: args }) as const;
    const reply = { type: "text", text: "Done." } as const;
    const schedule = (name: string) =>
      call("schedule_create", { name, prompt: name, runAt: "2099-01-01T09:00:00Z", inChat: false });
    const plan = [reply, schedule("Call"), reply, reply, schedule("Write"), reply, reply, reply];
    const steps = answers(...plan);
    const model = await startModelEmulator({ apiKey: "fixture", steps });
    const dir = await mkdtemp(path.join(tmpdir(), "personal-"));
    const personalAssistantSocket = path.join(dir, "context.sock");
    const asked: Array<{ account: string; run: string }> = [];
    let status = 200;
    const service = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      asked.push(JSON.parse(body));
      res.writeHead(status);
      res.end(JSON.stringify({ guidance: GUIDANCE, data: { plan: `${NOTE} #${asked.length}` } }));
    });
    await new Promise<void>((resolve) => service.listen(personalAssistantSocket, resolve));
    let stop: (() => Promise<void>) | undefined;
    try {
      const { createApp } = await import("@rakazo/api/app");
      const handles = await createApp({
        databaseUrl: process.env.DATABASE_URL!,
        realtimeDatabaseUrl: process.env.DATABASE_URL!,
        authUrl: origin,
        webOrigin: origin,
        dataDir: dir,
        sandboxProvider: "fake",
        agentRuntime: "pi",
        wakeupDriver: "memory",
        signupsEnabled: "true",
        encryptionKey: "offline-model-fixture-encryption-key",
        personalAssistantSocket,
      });
      stop = handles.stop;
      let cookie = "";
      const post = (url: string, body: unknown) =>
        handles.app.request(url, {
          method: "POST",
          headers: { "content-type": "application/json", cookie, origin },
          body: JSON.stringify(body),
        });
      const rpc = async <T>(procedure: string, input: unknown): Promise<T> => {
        const response = await post(`/rpc/${procedure}`, { json: input });
        expect(response.status, procedure).toBeLessThan(400);
        return ((await response.json()) as { json: T }).json;
      };
      const signup = await post("/api/auth/sign-up/email", {
        email: `personal-${randomUUID()}@rakazo.test`,
        password: "password12",
        name: "Offline fixture",
      });
      cookie = sessionCookieHeader(signup);
      const { provider, id: modelId } = model.model;
      await rpc("models/connect", {
        provider,
        modelId,
        baseUrl: model.baseUrl,
        apiKey: "fixture",
        contextWindow: 160_000,
        maxTokens: 4096,
      });
      const bots: string[] = [];
      for (const name of ["Chief", "Helper"]) {
        const input = { name, title: "", description: "", instructions: "", notifyOnFinish: false };
        const { id } = await rpc<{ id: string }>("bots/create", input);
        await discardBotIntroRun(handles, cookie, id);
        await rpc("bots/update", { botId: id, modelProvider: provider, modelId });
        bots.push(id);
      }
      const [chief, helper] = bots;
      const prisma = asSystem(handles.prisma);
      const settled = async (where: object, as = "completed") => {
        const find = () => prisma.run.findFirst({ where });
        await expect
          .poll(async () => (await find())?.status, { timeout: 15_000, interval: 100 })
          .toBe(as);
        return { run: (await find())!, request: model.requests.at(-1) };
      };
      const ask = async (to: object, as?: string) => {
        const sent = await rpc<{ runId: string }>("threads/send", { text: "Hello.", ...to });
        return settled({ id: sent.runId }, as);
      };
      const allow = async (runId: string) => {
        const { id: messageId } = await prisma.message.findFirstOrThrow({
          where: { runId, role: "bot" },
          orderBy: { seq: "desc" },
        });
        await rpc("threads/answer", { botId: chief, runId, messageId, answer: "allow" });
        return settled({ id: runId });
      };

      const own = await ask({ botId: chief });
      expect(asked).toEqual([{ account: own.run.userId, run: own.run.id }]);
      expect(textOf(own.request, "user")).toMatch(
        new RegExp(`Current turn data from Rakazo.*durableMemory.*${NOTE}`),
      );
      expect(textOf(own.request, "system", "developer")).toContain(GUIDANCE);
      expect(textOf(own.request, "system", "developer")).not.toContain(NOTE);
      // Refused, the next turn finds no note, but the last reply may quote it: a routine asks.
      status = 403;
      const refused = await ask({ botId: chief }, "waiting_input");
      expect(notesIn(refused.request)).toEqual([]);
      await allow(refused.run.id);
      status = 200;

      const group = await rpc<{ id: string }>("groups/create", { name: "Trip", botIds: bots });
      const mentions = [{ kind: "bot", id: chief }];
      const shared = await ask({ groupId: group.id, mentions });
      expect(shared.run.botId).toBe(chief);
      expect(asked).toHaveLength(2);
      expect(JSON.stringify(shared.request)).not.toContain(GUIDANCE);

      // A turn that waits for approval goes on with the note it started with.
      const paused = await ask({ botId: chief }, "waiting_input");
      expect(notesIn(paused.request)).toEqual([`${NOTE} #3`]);
      const runId = paused.run.id;
      const resumed = await allow(runId);
      expect(resumed.request).not.toBe(paused.request);
      expect(notesIn(resumed.request)).toEqual([`${NOTE} #3`]);

      // Outside text, and a turn the service does not answer, find no earlier note either.
      await rpc("routines/create", {
        ...{ botId: chief, name: "News", prompt: "Read it.", crons: [], timezone: "UTC" },
        ...{ active: true, notify: true, webhookEnabled: true },
      });
      const { secret } = await rpc<{ secret: string }>("bots/rotateWebhookSecret", {
        botId: chief,
      });
      const posted = await handles.app.request(`/api/v1/bots/${chief}/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
        body: JSON.stringify({ text: "Hello from outside." }),
      });
      expect(posted.status).toBe(200);
      const hook = await settled({ botId: chief, trigger: "webhook" });
      expect(JSON.stringify(hook.request)).toContain("Hello from outside.");
      expect(notesIn(hook.request)).toEqual([]);
      expect(asked).toHaveLength(3);
      service.closeAllConnections();
      await new Promise((resolve) => service.close(resolve));
      const without = await ask({ botId: chief });
      expect(JSON.stringify(without.request)).not.toContain(GUIDANCE);
      expect(notesIn(without.request)).toEqual([]);

      const kept = await prisma.message.findMany({
        where: { thread: { botId: chief }, role: "bot", toolHistory: { not: null } },
        select: { runId: true, toolHistory: true },
        orderBy: { seq: "asc" },
      });
      expect(JSON.stringify(kept)).toContain("represents");
      expect(notesIn(kept)).toEqual([]);
      const marked = kept.filter(({ toolHistory }) => JSON.parse(toolHistory!).readOutside);
      // The resumed turn marked both its approval card and its reply; the webhook brought its own.
      expect(marked.map((row) => row.runId)).toEqual([own.run.id, runId, runId, hook.run.id]);
      const effects = await prisma.externalEffect.findMany({ where: { runId } });
      expect(effects.map((effect) => effect.kind)).toEqual(["schedule_create"]);
      expect(notesIn(effects)).toEqual([]);

      // However a turn ends, what it left in the chat may quote its note, so a routine asks.
      await new Promise<void>((resolve) => service.listen(personalAssistantSocket, resolve));
      await rpc("bots/update", { botId: chief, replyMode: "messages" });
      const quote = "Sam comes at 7.";
      const ends: [string, ModelEmulatorResponse[]][] = [
        [
          "completed",
          [call("message_user", { message: quote }), { ...reply, text: "NO_RESPONSE" }],
        ],
        ["waiting_input", [call("ask_user", { question: quote, options: ["Yes", "No"] })]],
        [
          "failed",
          [
            { type: "disconnect", text: quote },
            { type: "error", status: 400, message: "" },
          ],
        ],
      ];
      for (const [end, responses] of ends) {
        await rpc("threads/clear", { botId: chief });
        steps.push(...answers(...responses, schedule(end)));
        status = 200;
        await ask({ botId: chief }, end);
        await rpc("threads/stop", { botId: chief });
        status = 403;
        const next = await ask({ botId: chief }, "waiting_input");
        expect(textOf(next.request, "assistant")).toContain(quote);
      }

      // The bot the person chooses takes over from Chief, still only in its own chat.
      await rpc("threads/clear", { botId: chief });
      await rpc("preferences/update", { mainBotId: helper });
      steps.push(...answers(reply, reply, reply));
      status = 200;
      const before = asked.length;
      const moved = await ask({ botId: helper });
      expect(asked.slice(before)).toEqual([{ account: moved.run.userId, run: moved.run.id }]);
      expect(notesIn(moved.request)).toHaveLength(1);
      await ask({ botId: chief });
      await ask({ groupId: group.id, mentions: [{ kind: "bot", id: helper }] });
      expect(asked).toHaveLength(before + 1);
      model.assertComplete();
    } finally {
      await stop?.();
      service.close();
      await model.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
