import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("the order of routines (API, PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let me: { userId: string; spaceId: string; botId: string };
  const address = `routine-order-${randomUUID()}@rakazo.test`;

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    me = await runAsSystem("routine order fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
  });
  afterAll(async () => {
    if (me) {
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: me.spaceId } });
      await system.user.deleteMany({ where: { id: me.userId } });
    }
    await db?.prisma.$disconnect();
    await db?.pool.end();
  });

  it("keeps routines as they were made and bots as they were asked for", async () => {
    const { spaceId, userId, botId } = me;
    const other = await system.bot.create({
      data: { spaceId, userId, name: "Second", color: "blue" },
    });
    // Written in another order than made, as rows are once routines have run.
    for (const bot of [botId, other.id])
      for (const day of [3, 1, 2])
        await system.routine.create({
          data: {
            spaceId,
            userId,
            botId: bot,
            name: `Day ${day}`,
            prompt: "Check in",
            crons: ["0 9 * * *"],
            createdAt: new Date(Date.UTC(2026, 0, day)),
          },
        });
    const deps = { prisma: db.prisma, env: {} } as unknown as RouterDeps;
    const actor = { ...me, email: address, isDeploymentOwner: false };
    const { routines } = createRouterClient(createRouter(deps), { context: { actor } });
    const names = (list: { name: string }[]) => list.map(({ name }) => name);
    const made = ["Day 1", "Day 2", "Day 3"];

    expect(names(await routines.list({ botId }))).toEqual(made);
    for (const botIds of [
      [botId, other.id],
      [other.id, botId, other.id],
    ]) {
      const batch = await routines.listForMentions({ botIds });
      expect(batch.map((bot) => bot.botId)).toEqual([...new Set(botIds)]);
      for (const bot of batch) expect(names(bot.routines)).toEqual(made);
    }
  });
});
