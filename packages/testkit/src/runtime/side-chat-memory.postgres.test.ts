import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createThreadMessage } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorResponse } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseAvailable = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";
const FACT = "Owns a blue umbrella.";

describe.skipIf(!databaseAvailable)("곁가지에서 기억하라고 한 것", () => {
  it("혼자 쓰는 동안만 본 대화도 알고 지울 수 있다", async () => {
    let replies: ModelEmulatorResponse[] = [];
    const quiet = { type: "text", text: "NO_RESPONSE" } as const;
    const step = { expect: () => undefined, response: () => replies.shift() ?? quiet };
    const steps = Array.from({ length: 60 }, () => step);
    const model = await startModelEmulator({ apiKey: "fixture", steps });
    const dir = await mkdtemp(path.join(tmpdir(), "side-chat-memory-"));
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
      });
      stop = handles.stop;
      const prisma = asSystem(handles.prisma);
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
      const signUp = async () => {
        const person = { email: `side-${randomUUID()}@rakazo.test`, name: "Offline fixture" };
        const response = await post("/api/auth/sign-up/email", {
          ...person,
          password: "password12",
        });
        const { id } = await prisma.user.findUniqueOrThrow({ where: { email: person.email } });
        return { id, cookie: sessionCookieHeader(response) };
      };
      const visitor = await signUp();
      const owner = await signUp();
      cookie = owner.cookie;
      const { provider, id: modelId } = model.model;
      await rpc("models/connect", {
        ...{ provider, modelId, baseUrl: model.baseUrl, apiKey: "fixture" },
        ...{ contextWindow: 160_000, maxTokens: 4096 },
      });
      const { id: botId } = await rpc<{ id: string }>("bots/create", {
        ...{ name: "Scout", title: "", description: "", instructions: "", notifyOnFinish: false },
      });
      await discardBotIntroRun(handles, cookie, botId);
      await rpc("bots/update", { botId, modelProvider: provider, modelId });

      /** 한마디 하고, 이 말에 답하려고 모델에 보낸 첫 요청에 기억이 들어 있는지 본다. */
      const ask = async (to: { sideThreadId?: string }, ...responses: ModelEmulatorResponse[]) => {
        replies = [...responses, quiet];
        const before = model.requests.length;
        const sent = { botId, ...to, text: "Hello." };
        const { runId } = await rpc<{ runId: string }>("threads/send", sent);
        const status = async () =>
          (await prisma.run.findUniqueOrThrow({ where: { id: runId } })).status;
        await expect.poll(status, { timeout: 15_000, interval: 50 }).toBe("completed");
        return JSON.stringify(model.requests[before]).includes(FACT);
      };
      const remember = (operation: Record<string, string>): ModelEmulatorResponse => ({
        ...{ type: "tool", id: `remember-${randomUUID()}`, name: "remember" },
        arguments: { operations: [operation] },
      });
      const privateNotes = async () =>
        (await rpc<Array<{ content: string }>>("memory/list", { botId, scope: "member" }))
          .map(({ content }) => content)
          .join("\n");

      /** 기억 화면의 용량 안내가 개인 기억도 세는지. */
      const budgetCounts = async () =>
        (
          await rpc<{ documents: Array<{ scope: string }> }>("memory/budget", { botId })
        ).documents.some(({ scope }) => scope === "member");

      const { id: threadId, spaceId } = await prisma.thread.findUniqueOrThrow({
        where: { botId },
      });
      const said = await createThreadMessage(prisma, {
        ...{ threadId, role: "bot", blocks: [{ kind: "text", text: "Hi." }] },
      });
      const { id: sideThreadId } = await rpc<{ id: string }>("threads/startSideChat", {
        ...{ botId, messageId: said.id },
      });
      expect(await ask({})).toBe(false);
      await ask({ sideThreadId }, remember({ action: "add", content: FACT }));
      expect(await privateNotes()).toContain(FACT);
      expect(await ask({}), "혼자일 때").toBe(true);
      expect(await budgetCounts()).toBe(true);

      const { organizationId } = await prisma.space.findUniqueOrThrow({ where: { id: spaceId } });
      // 조직에 들어온 사람은 기본 공간에도 함께 들어온다.
      const joined = { id: randomUUID(), role: "member", createdAt: new Date() };
      await prisma.member.create({ data: { ...joined, organizationId, userId: visitor.id } });
      const seat = { spaceId_userId: { spaceId, userId: visitor.id } };
      await prisma.spaceMember.findUniqueOrThrow({ where: seat });
      expect(await ask({}), "다른 사람이 들어온 뒤").toBe(false);
      expect(await budgetCounts()).toBe(false);
      expect(await ask({ sideThreadId }), "들어온 뒤의 곁가지").toBe(true);

      await prisma.spaceMember.delete({ where: seat });
      await ask({}, remember({ action: "remove", old_text: FACT }));
      expect(await privateNotes()).not.toContain(FACT);
    } finally {
      await stop?.();
      await model.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
