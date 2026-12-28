import { expect, it } from "vitest";
import { groupsArchivedWithBot } from "./archived-groups.js";

const group = (id: string, botIds: string[], archivedAt: string | null = null) => ({
  id,
  archivedAt,
  members: botIds.map((botId) => ({ botId, name: botId, color: "" })),
});
const ids = (bots: string[] | null, groups: ReturnType<typeof group>[] | null) =>
  groupsArchivedWithBot("a", { bots: bots?.map((id) => ({ id })) ?? null, groups }).map(
    ({ id }) => id,
  );

it("picks only the groups that this bot's archive closed", () => {
  expect(
    ids(
      ["a", "x", "y"],
      [
        group("pair", ["a", "b"]),
        group("last-two", ["a", "b", "x"]),
        group("already-closed", ["a", "x", "y"]),
        group("other-bot", ["b", "x"]),
        group("archived-itself", ["a", "b"], "2026-12-27T00:00:00Z"),
      ],
    ),
  ).toEqual(["pair", "last-two"]);
});

it("claims nothing when a list could not be read", () => {
  expect(ids(null, [group("pair", ["a", "b"])])).toEqual([]);
  expect(ids(["a"], null)).toEqual([]);
});
