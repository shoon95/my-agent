import { randomUUID } from "node:crypto";
import type { CalendarEntry } from "@rakazo/contracts";
import { asSystem, createDb, provisionMessagingIdentity, runAsTenant } from "@rakazo/db";
import { expect, it } from "vitest";
import { collectionTools } from "./run-tools-collections.js";

const url = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;

it.skipIf(!url)("saves, changes, keeps and clears the place a bot gives an event", async () => {
  const db = createDb(url as string);
  const system = asSystem(db.prisma);
  const { userId, spaceId, botId } = await provisionMessagingIdentity(system, {
    provider: "email",
    address: `place-${randomUUID()}@example.test`,
  });
  const run = { userId, spaceId };
  const ctx = { run, bot: { id: botId }, privateMemberUserId: null, deps: { prisma: db.prisma } };
  const calendar = async (args: object) => {
    const call = { args, finish: async (result: unknown) => result };
    return (await runAsTenant(run, async () =>
      collectionTools.workspace_calendar!(ctx as never, call as never),
    )) as unknown as { entry: CalendarEntry; entries: CalendarEntry[] };
  };
  const places = async () => {
    const { entries } = await calendar({
      from: "2026-12-26T00:00:00Z",
      to: "2026-12-27T00:00:00Z",
    });
    return entries.map((entry) => entry.location);
  };
  try {
    const event = { action: "create", title: "Dentist", starts_at: "2026-12-26T01:00:00.000Z" };
    const { entry } = await calendar({ ...event, location: " Pier 39\n" });
    expect(await places()).toEqual(["Pier 39"]);
    const change = (more: object) =>
      calendar({ action: "update", record_id: entry.recordId, ...more });
    await change({ location: "Coit Tower" });
    await change({ notes: "Bring card" });
    expect(await places()).toEqual(["Coit Tower"]);
    await change({ location: "" });
    expect(await places()).toEqual([null]);
  } finally {
    await system.user.delete({ where: { id: userId } });
    await db.pool.end();
  }
});
