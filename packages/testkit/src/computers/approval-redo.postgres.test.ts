import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { approvalExpireJob } from "@rakazo/adapter-kit";
import { ComposioConnector, FakeComposioClient } from "@rakazo/adapters";
import type { MessageBlock, ThreadSnapshot } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";

describe.skipIf(!enabled)("an approval a webhook waited too long for", () => {
  it("is done again once, after a new approval, and never from the expired card", async () => {
    vi.stubEnv("RAKAZO_OPENAI_COMPATIBLE_VISION_MODELS", "offline-fixture");
    const command = "rm -rf reports/weekly";
    const call = (id: string) =>
      ({ type: "tool", id, name: "shell", arguments: { command } }) as const;
    const apiKey = "offline-approval-redo-key";
    let redoPrompt = "";
    const model = await startModelEmulator({
      apiKey,
      steps: [
        { expect: () => undefined, response: call("missed") },
        {
          expect: (request) =>
            expect(JSON.stringify(request.messages.at(-1))).toContain("Nobody answered"),
          response: { type: "text", text: "Nobody approved it, so I kept the reports." },
        },
        {
          expect: (request) => {
            redoPrompt = JSON.stringify(request.messages.at(-1));
          },
          response: call("again"),
        },
        { expect: () => undefined, response: { type: "text", text: "Removed the reports." } },
      ],
    });
    const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-approval-redo-"));
    let stop: (() => Promise<void>) | undefined;
    try {
      const { createApp } = await import("@rakazo/api/app");
      const handles = await createApp({
        databaseUrl: process.env.DATABASE_URL!,
        realtimeDatabaseUrl: process.env.DATABASE_URL!,
        authUrl: origin,
        webOrigin: origin,
        dataDir,
        sandboxProvider: "fake",
        agentRuntime: "pi",
        wakeupDriver: "memory",
        signupsEnabled: "true",
        composio: new ComposioConnector({ client: new FakeComposioClient() }),
        encryptionKey: "offline-approval-redo-encryption-key",
      });
      stop = handles.stop;
      const db = asSystem(handles.prisma);
      const execute = vi.spyOn(handles.sandbox, "execute");
      const ran = () =>
        execute.mock.calls.filter(([, request]) => JSON.stringify(request).includes(command));
      const post = (url: string, body: unknown, cookie = "", authorization = "") =>
        handles.app.request(url, {
          method: "POST",
          headers: { "content-type": "application/json", cookie, authorization, origin },
          body: JSON.stringify(body),
        });
      const signup = await post("/api/auth/sign-up/email", {
        email: `approval-redo-${randomUUID()}@rakazo.test`,
        password: "password12",
        name: "Approval redo fixture",
      });
      const cookie = sessionCookieHeader(signup);
      const rpc = async <T>(procedure: string, input: unknown): Promise<T> => {
        const response = await post(`/rpc/${procedure}`, { json: input }, cookie);
        if (!response.ok) throw new Error(`${procedure}: ${response.status}`);
        return ((await response.json()) as { json: T }).json;
      };
      const { provider: modelProvider, id: modelId } = model.model;
      const connection = { provider: modelProvider, modelId, baseUrl: model.baseUrl, apiKey };
      await rpc("models/connect", { ...connection, contextWindow: 160_000, maxTokens: 4096 });
      const { id: botId } = await rpc<{ id: string }>("bots/create", {
        name: "Reports",
        title: "",
        description: "",
        instructions: "Handle each delivery.",
        notifyOnFinish: false,
      });
      await discardBotIntroRun(handles, cookie, botId);
      await rpc("bots/update", { botId, modelProvider, modelId });
      // Ask, with no rule for the tool: only the webhook makes shell ask.
      await rpc("autoReview/set", { mode: "ask" });
      const routine = { botId, name: "On delivery", prompt: "Handle the delivery.", crons: [] };
      const onDelivery = { timezone: "UTC", webhookEnabled: true, active: true };
      await rpc("routines/create", { ...routine, ...onDelivery });
      const { secret } = await rpc<{ secret: string }>("bots/rotateWebhookSecret", { botId });
      const note = "Clear last week's reports.";
      const delivered = await post(
        `/api/v1/bots/${botId}/webhook`,
        { note },
        "",
        `Bearer ${secret}`,
      );
      expect(delivered.ok).toBe(true);
      const { id: runId } = await vi.waitFor(
        () => db.run.findFirstOrThrow({ where: { botId, trigger: "webhook" } }),
        { timeout: 10_000 },
      );
      const reaches = (id: string, status: string) =>
        expect
          .poll(async () => (await db.run.findUniqueOrThrow({ where: { id } })).status, {
            timeout: 15_000,
            interval: 50,
          })
          .toBe(status);
      const card = async (id: string) => {
        const messages = await db.message.findMany({ where: { runId: id, role: "bot" } });
        return messages.flatMap((message) =>
          (message.blocks as MessageBlock[]).flatMap((block) =>
            block.kind === "ask" ? [{ messageId: message.id, block }] : [],
          ),
        );
      };

      await reaches(runId, "waiting_input");
      const [missed] = await card(runId);
      const missedEffect = missed!.block.approvalEffectId!;
      await handles.jobs.enqueue(approvalExpireJob(runId, missedEffect, new Date()));
      await reaches(runId, "completed");
      expect((await card(runId))[0]!.block).toMatchObject({ answer: "deny", expired: true });

      const redo = { botId, messageId: missed!.messageId, text: "Do it again" };
      await Promise.all([rpc("threads/redoApproval", redo), rpc("threads/redoApproval", redo)]);
      const started = await db.run.findMany({ where: { botId, trigger: "user" } });
      expect(started).toHaveLength(1);
      // 다시 시킨 말은 그 카드의 물음을, 앱이 제 언어로 바꿀 자리와 함께 인용한다.
      const { text, words } = missed!.block;
      const { messages } = await rpc<ThreadSnapshot>("threads/get", { botId });
      expect(
        messages.find(({ replyToMessageId }) => replyToMessageId === missed!.messageId),
      ).toMatchObject({ replyPreview: { text, card: { text, words: words!.text } } });
      const redoRun = started[0]!.id;
      await reaches(redoRun, "waiting_input");
      expect(redoPrompt).toContain(note);
      const asked = await card(redoRun);
      expect(asked).toMatchObject([{ block: { status: "pending" } }]);
      expect(ran()).toHaveLength(0);
      expect((await card(runId))[0]!.block).toMatchObject({ expired: true, redone: true });

      const { messageId } = asked[0]!;
      await rpc("threads/answer", { botId, runId: redoRun, messageId, answer: "allow" });
      await reaches(redoRun, "completed");
      model.assertComplete();
      expect(ran()).toHaveLength(1);
      // A message sent while it works waits for a run of its own, with the tools it should have.
      await db.run.update({ where: { id: redoRun }, data: { status: "running" } });
      await rpc("threads/send", { botId, text: "What is on today?" });
      const [waiting] = await db.steeringMessage.findMany({ where: { botId } });
      expect(waiting).toMatchObject({ runId: null });
    } finally {
      await stop?.();
      await model.close();
      await rm(dataDir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  }, 45_000);
});
