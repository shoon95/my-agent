import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { destroyBot } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  bootstrapUserSpace,
  createDb,
  createSpaceForMember,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("the main bot (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let me: Actor;
  let other: Actor;
  /** Another Space of mine, which is not the one my requests name. */
  let elsewhere: string;

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
  });
  afterAll(async () => {
    await db.prisma.$disconnect();
    await db.pool.end();
  });
  beforeEach(async () => {
    [me, other] = [await signup(), await signup()];
    const space = { currentSpaceId: me.spaceId, userId: me.userId, name: "Second" };
    elsewhere = (await createSpaceForMember(system, space)).id;
  });

  async function signup(): Promise<Actor> {
    const userId = randomUUID();
    const email = `${userId}@rakazo.test`;
    await system.user.create({ data: { id: userId, name: "Fixture", email } });
    const { spaceId } = await bootstrapUserSpace(system, { id: userId });
    return { userId, spaceId, email, isDeploymentOwner: false };
  }
  const makeBot = async (spaceId: string, userId = me.userId, access = "space") =>
    (await system.bot.create({ data: { spaceId, userId, name: "Bot", color: "blue", access } })).id;
  const join = async (spaceId: string, userId: string) => {
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
    const row = { id: randomUUID(), organizationId, userId, role: "member", createdAt: new Date() };
    await system.member.create({ data: row });
    const seat = { ...row, spaceId };
    await system.spaceMember.createMany({ data: seat, skipDuplicates: true });
  };
  /** Requests run with row-level security for the Space they name, as the server runs them. */
  const as = (actor: Actor) => {
    const deps = {
      prisma: db.prisma,
      env: { defaultProvider: "fake", defaultModel: "test", sandboxProvider: "fake" },
      events: { publishSpaceChange: async () => {} },
    } as unknown as RouterDeps;
    const client = createRouterClient(createRouter(deps), { context: { actor } });
    return {
      choose: (mainBotId: string) =>
        runAsTenant(actor, async () => (await client.preferences.update({ mainBotId })).mainBotId),
      read: () => runAsTenant(actor, async () => (await client.me()).mainBotId),
    };
  };

  it("keeps one choice for the account, in whichever Space it is made or read", async () => {
    await expect(as(me).read()).resolves.toBeNull();
    const [first, second] = [await makeBot(me.spaceId), await makeBot(elsewhere)];
    await expect(as(me).choose(first)).resolves.toBe(first);
    await expect(as(me).choose(second)).resolves.toBe(second);
    await expect(as({ ...me, spaceId: elsewhere }).read()).resolves.toBe(second);
    await expect(as(other).read()).resolves.toBeNull();
  });

  it("refuses a bot the person cannot open, and keeps the choice they had", async () => {
    const mine = await makeBot(me.spaceId);
    await as(me).choose(mine);
    await join(other.spaceId, me.userId);
    const archived = await makeBot(me.spaceId);
    await system.bot.update({ where: { id: archived }, data: { archivedAt: new Date() } });
    const stranger = await signup();
    for (const botId of [
      archived,
      "missing",
      await makeBot(stranger.spaceId, stranger.userId),
      await makeBot(other.spaceId, other.userId, "selected"),
    ])
      await expect(as(me).choose(botId)).rejects.toThrow();
    await expect(as(me).read()).resolves.toBe(mine);
    const open = await makeBot(other.spaceId, other.userId);
    await expect(as(me).choose(open)).resolves.toBe(open);
  });

  it("counts as no choice once the bot is archived, deleted or out of reach", async () => {
    const bot = await makeBot(me.spaceId);
    await as(me).choose(bot);
    await system.bot.update({ where: { id: bot }, data: { archivedAt: new Date() } });
    await expect(as(me).read()).resolves.toBeNull();
    await system.bot.update({ where: { id: bot }, data: { archivedAt: null } });
    await expect(as(me).read()).resolves.toBe(bot);
    await runAsTenant(me, () => db.prisma.bot.delete({ where: { id: bot } }));
    await expect(as(me).read()).resolves.toBeNull();

    await join(other.spaceId, me.userId);
    const theirs = await makeBot(other.spaceId, other.userId);
    await as(me).choose(theirs);
    const seat = { spaceId: other.spaceId, userId: me.userId };
    await system.bot.update({ where: { id: theirs }, data: { access: "selected" } });
    await expect(as(me).read()).resolves.toBeNull();
    await system.spaceMember.updateMany({ where: seat, data: { role: "owner" } });
    await expect(as(me).read()).resolves.toBe(theirs);
    await system.spaceMember.updateMany({ where: seat, data: { role: "member" } });
    await system.botMember.create({ data: { ...seat, botId: theirs } });
    await expect(as(me).read()).resolves.toBe(theirs);
    await system.spaceMember.deleteMany({ where: seat });
    await expect(as(me).read()).resolves.toBeNull();
  });

  it("deletes a chosen bot without holding it from a save of its person's account", async () => {
    const { userId, spaceId } = me;
    const id = await makeBot(spaceId);
    await as(me).choose(id);
    let deleted: Promise<unknown> | undefined;
    await system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
      const context = { operationId: id, traceId: id, spaceId, userId, botId: id };
      const signal = new AbortController().signal;
      const deps = { prisma: system, jobs: { cancel: async () => {} } } as never;
      const bot = { id, spaceId, userId, name: "Bot", archivedAt: null };
      deleted = destroyBot(deps, bot, { ...context, signal }, { deleteMemories: true });
      await new Promise((resolve) => setTimeout(resolve, 300));
      // A new time zone goes on to the person's routines, which go with the bot.
      await tx.$queryRaw`SELECT id FROM bots WHERE id = ${id} FOR UPDATE NOWAIT`;
    });
    await deleted;
    await expect(as(me).read()).resolves.toBeNull();
  });
});
