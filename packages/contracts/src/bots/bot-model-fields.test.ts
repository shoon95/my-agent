import { expect, it } from "vitest";
import { CreateBotInput } from "./bot.js";
import { UpdateBotInput } from "./update-bot.js";

const parsers = {
  create: (model: object) => CreateBotInput.safeParse({ name: "Scout", ...model }).success,
  update: (model: object) => UpdateBotInput.safeParse({ botId: "bot-1", ...model }).success,
};

it.each(["create", "update"] as const)("takes only a whole model to %s a bot", (action) => {
  const accepts = parsers[action];
  expect(accepts({})).toBe(true);
  expect(accepts({ modelProvider: "acme", modelId: "plain" })).toBe(true);
  expect(accepts({ modelProvider: null, modelId: null })).toBe(true);
  expect(accepts({ modelId: "plain" })).toBe(false);
  expect(accepts({ modelProvider: "acme" })).toBe(false);
  expect(accepts({ modelProvider: "", modelId: "" })).toBe(false);
  expect(accepts({ modelCredentialId: "key-1" })).toBe(false);
});
