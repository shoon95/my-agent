import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ComposioConnector, FakeComposioClient } from "@rakazo/adapters";
import type { MessageBlock } from "@rakazo/contracts";
import { outgoingDraftAnswer } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorStep } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const origin = "http://127.0.0.1:5173";
const apiKey = "offline-approval-then-blocked-key";

const mail = (id: string, name: string): ModelEmulatorStep["response"] => ({
  type: "tool",
  id,
  name,
  arguments: { recipient_email: "office@example.test", subject: "Form", body: "Hello" },
});

describe.skipIf(!databaseUrl)("a rule saved while a card waits", () => {
  it("uses up the approval it blocks, so the run can go on to the next one", async () => {
    let refused = "";
    const model = await startModelEmulator({
      apiKey,
      steps: [
        { expect() {}, response: mail("first", "GMAIL_SEND_EMAIL") },
        {
          expect: ({ messages }) => {
            refused = JSON.stringify(messages.at(-1));
          },
          response: mail("second", "GMAIL_CREATE_EMAIL_DRAFT"),
        },
        { expect() {}, response: { type: "text", text: "Done." } },
      ],
    });
    const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-approval-then-blocked-"));
    let stop: (() => Promise<void>) | undefined;
    try {
      const { createApp } = await import("@rakazo/api/app");
      const gmail = new FakeComposioClient();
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
        composio: new ComposioConnector({ client: gmail }),
        encryptionKey: "offline-approval-then-blocked-encryption-key",
      });
      stop = handles.stop;
      const db = asSystem(handles.prisma);
      let cookie = "";
      const post = (url: string, body: unknown) =>
        handles.app.request(url, {
          method: "POST",
          headers: { "content-type": "application/json", cookie, origin },
          body: JSON.stringify(body),
        });
      const call = async <T>(procedure: string, input: unknown = {}) => {
        const response = await post(`/rpc/${procedure}`, { json: input });
        expect(response.status, procedure).toBe(200);
        return ((await response.json()) as { json: T }).json;
      };
      cookie = sessionCookieHeader(
        await post("/api/auth/sign-up/email", {
          email: `approval-then-blocked-${randomUUID()}@example.test`,
          password: "password12",
          name: "Sender",
        }),
      );
      const { provider, id: modelId } = model.model;
      await call("models/connect", { provider, modelId, baseUrl: model.baseUrl, apiKey });
      await call("autoReview/set", { mode: "ask" });
      const app = { connectorId: "composio", provider: "GMAIL", displayName: "Mail" };
      await call("connections/complete", await call("connections/begin", app));
      const { id: botId } = await call<{ id: string }>("bots/create", { name: "Mailer" });
      await discardBotIntroRun(handles, cookie, botId);
      await call("bots/update", { botId, modelProvider: provider, modelId });
      const { runId } = await call<{ runId: string }>("threads/send", { botId, text: "Mail it." });

      /** Allows the newest card, which is number `count` of the run. */
      const allow = async (count: number) => {
        const cards = async () =>
          (await db.message.findMany({ where: { runId }, orderBy: { createdAt: "asc" } })).flatMap(
            (message) =>
              (message.blocks as MessageBlock[]).flatMap((block) =>
                block.kind === "ask" ? [{ messageId: message.id, block }] : [],
              ),
          );
        await expect.poll(async () => (await cards()).length, { timeout: 15_000 }).toBe(count);
        const { messageId, block } = (await cards()).at(-1)!;
        const draft = block.outgoingDraft;
        const answer = draft ? outgoingDraftAnswer(draft.values) : "allow";
        await call("threads/answer", { botId, runId, messageId, answer });
      };
      const mails = { runId, kind: { startsWith: "GMAIL" } };
      await expect
        .poll(() => db.externalEffect.count({ where: mails }), { timeout: 15_000 })
        .toBe(1);
      const rule = { effect: "deny", matchKind: "tool", matchValue: "GMAIL_SEND_EMAIL" };
      await call("approvalRules/set", rule);
      await allow(1);
      await allow(2);

      const run = () => db.run.findUniqueOrThrow({ where: { id: runId } });
      await expect.poll(async () => (await run()).status, { timeout: 15_000 }).toBe("completed");
      expect(refused).toContain("blocked in this space");
      expect(gmail.executions.map(({ tool }) => tool)).toEqual(["GMAIL_CREATE_EMAIL_DRAFT"]);
      const effects = await db.externalEffect.findMany({
        where: mails,
        orderBy: { createdAt: "asc" },
      });
      expect(effects.map(({ status }) => status)).toEqual(["denied", "completed"]);
      // An answer of Deny leaves no result.
      expect(effects[0]!.result).toEqual({ refused: "rule" });
    } finally {
      await stop?.();
      await model.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  }, 60_000);
});
