import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FakeWebProvider } from "@rakazo/adapters";
import { deferred } from "@rakazo/core/test-async";
import { createThreadMessage, handQueuedRunToWorkingRun } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorRequest, ModelEmulatorResponse } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseAvailable = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";
const QUOTE = "The parcel is at the door.";
const HELPER_TASK = "Find the parcel.";

describe.skipIf(!databaseAvailable)("a turn that read outside words", () => {
  it("has the next turn ask before it acts, however it or its helper ended", async () => {
    // The chat's turns and the helper's run side by side, so each takes its answers from its own.
    let chat: ModelEmulatorResponse[] = [];
    let helper: ModelEmulatorResponse[] = [];
    const respond = (request: ModelEmulatorRequest): ModelEmulatorResponse => {
      const asked = JSON.stringify(request.messages.findLast(({ role }) => role === "user"));
      // What comes back may quote the task.
      const helping = asked.includes(HELPER_TASK) && !/helper_result|reply_target/.test(asked);
      return (helping ? helper : chat).shift() ?? { type: "text", text: "NO_RESPONSE" };
    };
    const step = { expect: () => undefined, response: respond };
    const steps = Array.from({ length: 400 }, () => step);
    const model = await startModelEmulator({ apiKey: "fixture", steps });
    const pages = new FakeWebProvider();
    pages.searchHits = [{ title: "Parcel", url: "https://example.test/parcel", snippet: QUOTE }];
    const dir = await mkdtemp(path.join(tmpdir(), "outside-words-"));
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
        web: pages,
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
        email: `outside-${randomUUID()}@rakazo.test`,
        password: "password12",
        name: "Offline fixture",
      });
      cookie = sessionCookieHeader(signup);
      const { provider, id: modelId } = model.model;
      await rpc("models/connect", {
        ...{ provider, modelId, baseUrl: model.baseUrl, apiKey: "fixture" },
        ...{ contextWindow: 160_000, maxTokens: 4096 },
      });
      const newBot = async (name: string) => {
        const { id } = await rpc<{ id: string }>("bots/create", {
          ...{ name, title: "", description: "", instructions: "", notifyOnFinish: false },
        });
        await discardBotIntroRun(handles, cookie, id);
        const messages = { replyMode: "messages", modelProvider: provider, modelId };
        await rpc("bots/update", { botId: id, ...messages });
        return id;
      };
      const botId = await newBot("Scout");
      const prisma = asSystem(handles.prisma);
      const { spaceId } = await prisma.bot.findUniqueOrThrow({ where: { id: botId } });
      const patience = { timeout: 15_000, interval: 50 };
      const newest = { orderBy: { createdAt: "desc" } } as const;
      const settled = (where: object) => {
        const status = async () => (await prisma.run.findFirst({ where, ...newest }))?.status;
        return expect.poll(status, patience).not.toMatch(/queued|leased|running|undefined/);
      };
      const finished = async (id: string) => {
        await settled({ id });
        return prisma.run.findUniqueOrThrow({ where: { id } });
      };
      type Chat = string | { groupId: string } | { botId: string; sideThreadId: string };
      const chatOf = (to: Chat) => (typeof to === "string" ? { botId: to } : to);
      const askBot = async (to: Chat, ...responses: ModelEmulatorResponse[]) => {
        chat = responses;
        const sent = { ...chatOf(to), text: "Hello." };
        const { runId } = await rpc<{ runId: string }>("threads/send", sent);
        return finished(runId);
      };
      const ask = (...responses: ModelEmulatorResponse[]) => askBot(botId, ...responses);
      const call = (name: string, args: Record<string, unknown>) =>
        ({ type: "tool", id: `${name}-${randomUUID()}`, name, arguments: args }) as const;
      const say = () => call("message_user", { message: QUOTE });
      const onIt = () => call("message_user", { message: "On it." });
      const quiet = { type: "text", text: "NO_RESPONSE" } as const;
      const schedule = () => {
        const when = { runAt: "2099-01-01T09:00:00Z", inChat: false };
        return call("schedule_create", { name: randomUUID(), prompt: "Write.", ...when });
      };
      /** Whether the next turn waits for approval of an action a chat without outside words takes. */
      const nextTurnAsks = async (of: Chat = botId, to = chatOf(of)) => {
        // A run another one woke would take this turn's answers.
        const active = { spaceId, status: { in: ["queued", "leased", "running"] } };
        await expect.poll(() => prisma.run.count({ where: active }), patience).toBe(0);
        const next = await askBot(of, schedule(), quiet);
        expect(JSON.stringify(model.requests.at(-1))).toContain(QUOTE);
        await rpc("threads/stop", to);
        if (!("sideThreadId" in to)) await rpc("threads/clear", to);
        return next.status === "waiting_input";
      };
      /** Runs the turn's one approved action. */
      const approve = async (runId: string) => {
        const card = await prisma.message.findFirstOrThrow({
          where: { runId, role: "bot" },
          orderBy: { seq: "desc" },
        });
        await rpc("threads/answer", { botId, runId, messageId: card.id, answer: "allow" });
        await settled({ id: runId });
      };

      const web = () => call("web_search", { query: "parcel" });
      const calculate = () => call("shell", { command: "echo 437" });
      const reads = [[web, true] as const, [calculate, false] as const];
      const ends: Record<string, () => ModelEmulatorResponse[]> = {
        completed: () => [say(), quiet],
        failed: () => [
          { type: "disconnect", text: QUOTE },
          { type: "error", status: 400, message: "" },
        ],
        waiting_input: () => [call("ask_user", { question: QUOTE, options: ["Yes", "No"] })],
        waiting_takeover: () => [call("request_takeover", { reason: QUOTE })],
      };
      for (const [end, build] of Object.entries(ends)) {
        for (const [read, asks] of reads) {
          expect((await ask(read(), ...build())).status).toBe(end);
          await rpc("threads/stop", { botId });
          expect.soft(await nextTurnAsks(), `${end} after ${read().name}`).toBe(asks);
        }
      }

      // Stopped while the model still writes, after a message is already in the chat.
      const writing = deferred();
      const stopped = ask(web(), say(), { type: "hold", onOpen: () => writing.resolve() });
      await writing.promise;
      await rpc("threads/stop", { botId });
      expect((await stopped).status).toBe("cancelled");
      expect.soft(await nextTurnAsks(), "stopped").toBe(true);

      // Paused for approval, then resumed from its saved turn.
      const paused = await ask(web(), schedule(), say(), quiet);
      expect(paused.status).toBe("waiting_input");
      await approve(paused.id);
      expect.soft(await nextTurnAsks(), "resumed").toBe(true);

      // What a helper brings back is outside content only if the helper read some.
      for (const [read, asks] of reads) {
        helper = [read(), { type: "text", text: QUOTE }];
        const task = call("run_subagent", { name: "helper", task: HELPER_TASK });
        const { id } = await ask(onIt(), task, quiet, say(), quiet);
        const delegated = await prisma.run.findFirstOrThrow({ where: { delegatedFromRunId: id } });
        await settled({ delegatedFromRunId: delegated.id });
        expect.soft(await nextTurnAsks(), `helper after ${read().name}`).toBe(asks);
      }

      // A side chat reads the turns before the message it opens from, but not what tools returned.
      for (const [read, asks] of reads) {
        const { id: runId } = await ask(read(), say(), quiet);
        const said = await prisma.message.findFirstOrThrow({ where: { runId, role: "bot" } });
        const from = { botId, messageId: said.id };
        const side = await rpc<{ id: string }>("threads/startSideChat", from);
        const asked = await nextTurnAsks({ botId, sideThreadId: side.id });
        expect.soft(asked, `side chat after ${read().name}`).toBe(asks);
        await rpc("threads/clear", { botId });
      }

      // What this server keeps or answers itself is not outside content; what a command fetched is.
      const tea = { action: "add", content: "Likes tea.", text: "Likes tea." };
      await ask(call("remember", { operations: [tea] }), quiet);
      await rpc("threads/clear", { botId });
      const use = (name: string, args = {}) => call("use_tool", { name, arguments: args });
      const reminder = { list: { accountId: "a", listId: "l" }, title: "Milk" };
      for (const [label, read, asks] of [
        ["a memory it wrote", call("recall_memory", { query: "Likes tea" }), false],
        ["its usage", use("read_usage"), false],
        ["an empty list", use("schedule_events"), false],
        ["no reminders to read", use("list_reminders"), false],
        ["a reminder it made", use("create_reminder", reminder), false],
        ["an issue", call("shell", { command: "gh issue view 3 --comments" }), true],
      ] as const) {
        const run = await ask(read, say(), quiet);
        if (run.status === "waiting_input") await approve(run.id);
        expect.soft(await nextTurnAsks(), label).toBe(asks);
      }

      // What woke the bot stays in the chat even when the turn it started says nothing.
      const saved = { botId, timezone: "UTC", active: true, notify: true };
      const watching = { name: "News", prompt: "Tell me only what matters.", crons: [] };
      await rpc("routines/create", { ...saved, ...watching, webhookEnabled: true });
      const { secret } = await rpc<{ secret: string }>("bots/rotateWebhookSecret", { botId });
      for (const [end, response] of [
        ["completed", quiet],
        ["failed", { type: "error", status: 400, message: "" }],
      ] as const) {
        chat = [response];
        await handles.app.request(`/api/v1/bots/${botId}/webhook`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
          body: JSON.stringify({ text: QUOTE }),
        });
        await settled({ botId, trigger: "webhook", status: end });
        expect.soft(await nextTurnAsks(), `webhook ${end} in silence`).toBe(true);
      }

      // The owner's own schedule, handed to a working turn, is stored the same way.
      const yearly = { name: "Parcel", prompt: QUOTE, crons: ["0 9 1 1 *"], inChat: true };
      const routine = await rpc<{ id: string }>("routines/create", { ...saved, ...yearly });
      const testRun = () => rpc<{ runId: string }>("routines/testRun", { routineId: routine.id });
      const working = deferred();
      const busy = ask({ type: "hold", onOpen: () => working.resolve() });
      await working.promise;
      const due = await testRun();
      const handed = { runId: due.runId, text: QUOTE };
      expect(await handQueuedRunToWorkingRun(prisma, handed)).not.toBeNull();
      await rpc("threads/stop", { botId });
      await busy;
      expect.soft(await nextTurnAsks(), "own schedule").toBe(false);

      // Another bot's message that the receiving bot took in without a word, sent by the turn that
      // read or by a later one. It outlives the chat it was sent from.
      const peerId = await newBot("Relay");
      const tell = () => call("message_bot", { bot_id: peerId, message: QUOTE, intent: "fyi" });
      const peerAsks = async () => {
        await settled({ botId: peerId, trigger: "bot_message" });
        await rpc("threads/clear", { botId });
        return nextTurnAsks(peerId);
      };
      for (const [read, asks] of reads) {
        await ask(read(), tell(), quiet);
        expect.soft(await peerAsks(), `told after ${read().name}`).toBe(asks);
        await ask(read(), say(), quiet);
        await ask(tell(), quiet);
        expect.soft(await peerAsks(), `told a turn after ${read().name}`).toBe(asks);

        // Asked by another bot, a run repeats what an earlier turn of its own chat read.
        await askBot(peerId, read(), say(), quiet);
        helper = [{ type: "text", text: QUOTE }];
        await ask(onIt(), call("message_bot", { bot_id: peerId, message: HELPER_TASK }), quiet);
        await settled({ botId, trigger: "bot_message" });
        expect.soft(await nextTurnAsks(), `answered a turn after ${read().name}`).toBe(asks);
        await rpc("threads/clear", { botId: peerId });

        // 예약은 대화가 전에 읽은 것 때문에 멈추지 않는다. 대신 전하는 말에 그 표시가 붙는다.
        await ask(read(), say(), quiet);
        chat = [tell(), quiet];
        const relayed = await finished((await testRun()).runId);
        expect.soft(relayed.status, `schedule after ${read().name}`).toBe("completed");
        expect.soft(await peerAsks(), `told by a schedule after ${read().name}`).toBe(asks);

        // 예약이 만드는 새 예약은 나중에 주인의 말로 돌아서, 바깥 글이 섞인 답을 읽었으면 묻는다.
        await ask(read(), say(), quiet);
        chat = [schedule(), quiet];
        const planned = await finished((await testRun()).runId);
        const waits = asks ? "waiting_input" : "completed";
        expect.soft(planned.status, `planned by a schedule after ${read().name}`).toBe(waits);
        await rpc("threads/stop", { botId });
        await rpc("threads/clear", { botId });
      }

      // A group's next member reads what the one before it passed on, and a new bot its first task.
      const trip = { name: "Trip", botIds: [botId, peerId] };
      const { id: groupId } = await rpc<{ id: string }>("groups/create", trip);
      const inGroup = (id: string) => ({ groupId, mentions: [{ kind: "bot", id }] });
      for (const [read, asks] of reads) {
        const next = { bot_id: peerId, message: QUOTE };
        await askBot(inGroup(botId), read(), call("handoff_to_bot", next), quiet);
        await settled({ botId: peerId, trigger: "follow_up" });
        const asked = await nextTurnAsks(inGroup(peerId), { groupId });
        expect.soft(asked, `handed over after ${read().name}`).toBe(asks);

        const spawn = async (...answers: ModelEmulatorResponse[]) => {
          helper = answers;
          const task = { name: `Child ${randomUUID()}`, prompt: `${HELPER_TASK} ${QUOTE}` };
          const made = await ask(read(), use("spawn_bot", task), quiet);
          if (made.status === "waiting_input") await approve(made.id);
          const where = { parentBotId: botId };
          const child = await prisma.bot.findFirstOrThrow({ where, ...newest });
          await settled({ botId: child.id, trigger: "spawn" });
          await rpc("threads/clear", { botId });
          return child.id;
        };
        const child = await spawn(quiet);
        expect.soft(await nextTurnAsks(child), `new bot after ${read().name}`).toBe(asks);
        await spawn(tell(), quiet);
        expect.soft(await peerAsks(), `told by a new bot after ${read().name}`).toBe(asks);
      }

      // Other people's words from a connected chat app, or an agent in another Space.
      const { id: threadId } = await prisma.thread.findUniqueOrThrow({ where: { botId } });
      const person = { provider: "whatsapp", channelId: "c", fromAddress: "+1", fromLabel: "Kim" };
      const agent = { fromBotId: "elsewhere", fromBotName: "Visitor" };
      for (const from of [
        { kind: "channel_message" as const, ...person },
        { kind: "bot_message_received" as const, ...agent },
      ]) {
        const blocks = [{ ...from, text: QUOTE, hop: 0 }];
        await createThreadMessage(prisma, { threadId, role: "user", blocks });
        expect.soft(await nextTurnAsks(), from.kind).toBe(true);
      }
    } finally {
      await stop?.();
      await model.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
