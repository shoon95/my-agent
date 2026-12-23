import { expect, it } from "vitest";
import { mainBot } from "./main-bot.js";

const bot = (id: string, name = id) => ({ id, name });

it.each([
  ["the bot they chose, whatever its name", "b", [bot("a", "Chief"), bot("b")], "b"],
  ["nobody when the bot they chose is not here", "gone", [bot("a", "Chief")], undefined],
  ["Chief until they choose", null, [bot("a"), bot("b", "Chief")], "b"],
  ["Chief on a server without the choice", undefined, [bot("a"), bot("b", "Chief")], "b"],
  ["nobody when none is named Chief, not even an only bot", null, [bot("a")], undefined],
])("picks %s", (_case, chosen, bots, expected) => {
  expect(mainBot(bots, chosen)?.id).toBe(expected);
});
