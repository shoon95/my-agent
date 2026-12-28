import { expect, it } from "vitest";
import { newBotModel } from "./bot-model-update.js";

it("drops the model asked for under a lock, which can lift before the bot is saved", async () => {
  const policy = { modelProvider: "acme", modelId: "locked" };
  const prisma = { spacePolicy: { findUnique: async () => policy } };
  const model = await newBotModel(
    prisma as unknown as Parameters<typeof newBotModel>[0],
    () => ({}) as ReturnType<Parameters<typeof newBotModel>[1]>,
    { userId: "user", spaceId: "space" } as Parameters<typeof newBotModel>[2],
    { modelProvider: "acme", modelId: "not-connected" },
  );
  expect(model).toEqual({ modelProvider: null, modelId: null, modelCredentialId: null });
});
