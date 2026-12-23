import { randomUUID } from "node:crypto";
import { asSystem, clearThread, createDb, provisionMessagingIdentity } from "@rakazo/db";
import { afterAll, describe, expect, it } from "vitest";
import { replaceCompletedExternalEffectResult } from "./approval-effect.js";

const url = process.env.VERIFY_DATABASE ? process.env.DATABASE_URL : undefined;

describe.skipIf(!url)("a completed call's result (PostgreSQL)", () => {
  const db = createDb(url ?? "postgresql://unused");
  const system = asSystem(db.prisma);
  afterAll(async () => {
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  it("is replaced until its chat is cleared", async () => {
    const { spaceId, userId, botId, threadId } = await provisionMessagingIdentity(system, {
      provider: "email",
      address: `effect-${randomUUID()}@example.test`,
      displayName: null,
    });
    const chat = { spaceId, userId, botId, threadId };
    const task = await system.task.create({
      data: { ...chat, prompt: "Connect it", status: "completed" },
    });
    const run = await system.run.create({
      data: { ...chat, taskId: task.id, status: "running", trigger: "user" },
    });
    const { id } = await system.externalEffect.create({
      data: {
        spaceId,
        runId: run.id,
        kind: "request_secret",
        idempotencyKey: randomUUID(),
        status: "completed",
        request: {},
        result: { submitted: true },
      },
    });
    const result = async () =>
      (await system.externalEffect.findUniqueOrThrow({ where: { id } })).result;

    expect(await replaceCompletedExternalEffectResult(system, id, { connected: true })).toBe(true);
    expect(await result()).toEqual({ connected: true });

    await clearThread(system, chat);

    // The service was still answering the code when the chat was cleared.
    const late = { connected: false, connectionError: "Late answer" };
    expect(await replaceCompletedExternalEffectResult(system, id, late)).toBe(false);
    expect(await result()).toBeNull();
  });
});
