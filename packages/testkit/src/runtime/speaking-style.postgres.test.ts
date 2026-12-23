import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Bot } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const origin = "http://127.0.0.1:5173";

it.skipIf(!databaseUrl)(
  "tells the model a chosen style once, and nothing by default",
  async () => {
    const step = { expect: () => undefined, response: { type: "text", text: "Done." } as const };
    const model = await startModelEmulator({ apiKey: "fixture", steps: Array(4).fill(step) });
    const dataDir = await mkdtemp(path.join(tmpdir(), "speaking-style-"));
    const { createApp } = await import("@rakazo/api/app");
    const handles = await createApp({
      databaseUrl: databaseUrl!,
      realtimeDatabaseUrl: databaseUrl!,
      authUrl: origin,
      webOrigin: origin,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "pi",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      encryptionKey: "offline-model-fixture-encryption-key",
    });
    let cookie = "";
    const post = (url: string, body: unknown) =>
      handles.app.request(url, {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin },
        body: JSON.stringify(body),
      });
    const rpc = async <T = Bot>(procedure: string, input: unknown): Promise<T> => {
      const response = await post(`/rpc/${procedure}`, { json: input });
      expect(response.status, procedure).toBeLessThan(400);
      return ((await response.json()) as { json: T }).json;
    };
    /** The system prompt of the bot's next turn. */
    const promptFor = async (botId: string) => {
      const { runId } = await rpc<{ runId: string }>("threads/send", { botId, text: "Hello." });
      const run = () => asSystem(handles.prisma).run.findUniqueOrThrow({ where: { id: runId } });
      await expect.poll(async () => (await run()).status, { timeout: 15_000 }).toBe("completed");
      const messages = model.requests.at(-1)!.messages;
      return JSON.stringify(messages.filter(({ role }) => role !== "user" && role !== "assistant"));
    };
    try {
      const email = `style-${randomUUID()}@rakazo.test`;
      const account = { email, password: "password12", name: "Offline fixture" };
      cookie = sessionCookieHeader(await post("/api/auth/sign-up/email", account));
      const { provider, id: modelId } = model.model;
      const connection = { provider, modelId, baseUrl: model.baseUrl, apiKey: "fixture" };
      await rpc("models/connect", { ...connection, contextWindow: 160_000, maxTokens: 4096 });
      const profile = { name: "Chief", title: "", description: "", instructions: "Be kind." };
      const { id: botId } = await rpc("bots/create", { ...profile, notifyOnFinish: false });
      await discardBotIntroRun(handles, cookie, botId);
      await rpc("bots/update", { botId, modelProvider: provider, modelId });

      const unchosen = await promptFor(botId);
      expect(unchosen).not.toContain("When you talk to the user, speak");
      const updated = await rpc("bots/update", { botId, speakingStyle: "casual" });
      expect(updated.speakingStyle).toBe("casual");
      const casual = /\\nWhen you talk to the user, speak casually.*?wins\./;
      const [before, after, more] = (await promptFor(botId)).split(casual);
      expect([before! + after!, more]).toEqual([unchosen, undefined]);
      expect(before).toContain("Be kind.");
      await rpc("bots/update", { botId, speakingStyle: "default" });
      expect(await promptFor(botId)).toBe(unchosen);
      await rpc("bots/update", { botId, speakingStyle: "polite" });
      // An app from before the choice saves without it.
      await rpc("bots/update", { botId, notifyOnFinish: true });
      const copy = await rpc("bots/duplicate", { botId });
      expect(await promptFor(copy.id)).toContain("speak politely");
    } finally {
      await handles.stop();
      await model.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
  60_000,
);
