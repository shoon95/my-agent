import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ComposioConnector, FakeComposioClient } from "@rakazo/adapters";
import { describe, expect, it, vi } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorStep } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";
import { asSystem } from "../system-db.js";

const databaseAvailable = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const origin = "http://127.0.0.1:5173";
const apiKey = "offline-sensitive-send-key";

/** Made up: only the resident number's check digit is worked out. */
const MAILS: Array<{ body: string; shown?: string; kind?: string; answer?: "allow" | "deny" }> = [
  {
    body: "예약자 홍길동 000101-3000008",
    shown: "예약자 홍길동 000101-•••••••",
    kind: "resident_number",
    answer: "allow",
  },
  {
    body: "- **아이디:** hong\n- **비밀번호:** hunter2x",
    shown: "- **비밀번호:** ••••••••",
    kind: "password",
    answer: "deny",
  },
  { body: "결제번호 251215-3456789 환불 부탁드립니다." },
];

describe.skipIf(!databaseAvailable)(
  "a mail an Always allow rule or the approval model passes",
  () => {
    it.each(MAILS)(
      "waits for one card only when it carries a private detail: $body",
      async ({ body, shown, kind, answer }) => {
        // The scripted approval model passes everything.
        vi.stubEnv("AGENT_RUNTIME", "scripted");
        vi.stubEnv("RAKAZO_AUTO_REVIEW_PROVIDER", "scripted");
        const send = (id: string, body: string): ModelEmulatorStep["response"] => ({
          type: "tool",
          id,
          name: "GMAIL_SEND_EMAIL",
          arguments: { recipient_email: "office@example.test", subject: "Form", body },
        });
        const model = await startModelEmulator({
          apiKey,
          steps: [
            { expect() {}, response: send("first", body) },
            ...(answer === "allow"
              ? [{ expect() {}, response: send("second", `Once more: ${body}`) }]
              : []),
            { expect() {}, response: { type: "text", text: "Done." } },
          ],
        });
        const dataDir = await mkdtemp(path.join(tmpdir(), "rakazo-sensitive-send-"));
        let stop: (() => Promise<void>) | undefined;
        try {
          const { createApp } = await import("@rakazo/api/app");
          const gmail = new FakeComposioClient();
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
            composio: new ComposioConnector({ client: gmail }),
            encryptionKey: "offline-sensitive-send-encryption-key",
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
              email: `sensitive-send-${randomUUID()}@example.test`,
              password: "password12",
              name: "Sender",
            }),
          );
          const { provider, id: modelId } = model.model;
          await call("models/connect", {
            provider,
            modelId,
            baseUrl: model.baseUrl,
            apiKey,
          });
          await call("autoReview/set", { mode: "auto" });
          if (answer === "allow")
            await call("approvalRules/set", {
              effect: "always_allow",
              matchKind: "tool",
              matchValue: "GMAIL_SEND_EMAIL",
            });
          const begun = await call("connections/begin", {
            connectorId: "composio",
            provider: "GMAIL",
            displayName: "Mail",
          });
          await call("connections/complete", begun);
          const bot = await call<{ id: string }>("bots/create", {
            name: "Mailer",
            title: "",
            description: "",
            instructions: "",
            notifyOnFinish: false,
          });
          await discardBotIntroRun(handles, cookie, bot.id);
          await call("bots/update", { botId: bot.id, modelProvider: provider, modelId });
          const { runId } = await call<{ runId: string }>("threads/send", {
            botId: bot.id,
            text: "Mail the form to the office.",
          });
          const reach = (status: string) =>
            expect
              .poll(async () => (await db.run.findUniqueOrThrow({ where: { id: runId } })).status, {
                timeout: 15_000,
                interval: 100,
              })
              .toBe(status);
          const mails = () => gmail.executions.filter(({ tool }) => tool === "GMAIL_SEND_EMAIL");
          const cards = async () =>
            (await db.message.findMany({ where: { runId } })).flatMap((message) =>
              (message.blocks as Array<{ kind: string }>)
                .filter((block) => block.kind === "ask")
                .map((block) => ({ messageId: message.id, block })),
            );

          if (answer) {
            await reach("waiting_input");
            expect(mails()).toHaveLength(0);
            const [card] = await cards();
            expect(card!.block).toMatchObject({
              detail: expect.stringContaining(shown!),
              sensitive: [{ kind }],
              actions: [{ id: "allow" }, { id: "deny" }],
            });
            expect(JSON.stringify(card!.block)).not.toMatch(/3000008|hunter2x/);
            await call("threads/answer", {
              botId: bot.id,
              runId,
              messageId: card!.messageId,
              answer,
            });
          }
          await reach("completed");
          model.assertComplete();
          // Approved, the same number may go to the same person again without another card.
          expect(mails()).toHaveLength({ allow: 2, deny: 0, none: 1 }[answer ?? "none"]);
          expect(await cards()).toHaveLength(answer ? 1 : 0);
        } finally {
          await stop?.();
          await model.close();
          await rm(dataDir, { recursive: true, force: true });
          vi.unstubAllEnvs();
        }
      },
      45_000,
    );
  },
);
