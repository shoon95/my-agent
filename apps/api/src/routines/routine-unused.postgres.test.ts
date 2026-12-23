import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createRouterClient } from "@orpc/server";
import { routineJobKey } from "@rakazo/adapter-kit";
import { createRunExecutor, updateScheduleFromTool } from "@rakazo/adapters";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  pauseRoutines,
  provisionMessagingIdentity,
  resumeRoutines,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const DAY_MS = 86_400_000;
const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("routines no longer in use (API, PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let me: { userId: string; spaceId: string; botId: string; threadId: string };
  const address = `routine-unused-${randomUUID()}@rakazo.test`;
  const ago = (days: number) => new Date(Date.now() - days * DAY_MS);
  const jobs = { cancel: vi.fn(), enqueue: vi.fn() };
  const deps = () => ({
    prisma: db.prisma,
    env: {},
    events: createThreadEvents(db.prisma),
    jobs,
  });
  const as = (other: Partial<typeof me> = {}) =>
    createRouterClient(createRouter(deps() as unknown as RouterDeps), {
      context: { actor: { ...me, ...other, email: address, isDeploymentOwner: false } },
    }).routines;
  const add = (name: string, data: Partial<Prisma.RoutineUncheckedCreateInput> = {}) =>
    system.routine.create({
      data: {
        spaceId: me.spaceId,
        botId: me.botId,
        userId: me.userId,
        name,
        prompt: "Check in",
        crons: ["0 9 * * *"],
        ...data,
      },
    });
  /** Set for a time, then turned off as every release does it: by clearing that time. */
  const once = async (name: string, at: Date, data: Prisma.RoutineUpdateManyMutationInput = {}) => {
    const { id } = await add(name, { crons: ["@once"], active: true, nextRunAt: at });
    await system.routine.updateMany({
      where: { id },
      data: { active: false, nextRunAt: null, ...data },
    });
    return id;
  };
  const run = async (
    db: Prisma.TransactionClient,
    routineId: string,
    status: "queued" | "failed" | "completed",
    data: Partial<Prisma.RunUncheckedCreateInput> = {},
  ) => {
    const { spaceId, botId, threadId, userId } = me;
    const base = { spaceId, botId, threadId, userId };
    const task = await db.task.create({ data: { ...base, prompt: "Check in", status: "queued" } });
    return db.run.create({
      data: { ...base, taskId: task.id, routineId, trigger: "routine", status, ...data },
    });
  };
  const reasons = async () =>
    Object.fromEntries(
      (await as().list({ botId: me.botId })).map(({ name, unused }) => [name, unused?.reason]),
    );
  const unused = async (routineId: string) => {
    const routines = await as().list({ botId: me.botId });
    const updatedAt = routines.find(({ id }) => id === routineId)?.unused?.updatedAt;
    if (!updatedAt) throw new Error("not shown as unused");
    return { routineId, updatedAt };
  };
  const setInChat = (routineId: string, runAt: string) => {
    const change = { ...me, routineId, active: true, schedule: { runAt } };
    return runAsTenant(me, () => updateScheduleFromTool(deps() as never, change));
  };
  /** The job queued for that time comes due. */
  const wake = (routineId: string, at: Date) =>
    runAsSystem("routine wakeup", () =>
      createRunExecutor({ ...deps(), prisma: system } as never).wakeRoutine(
        routineId,
        at.toISOString(),
      ),
    );
  const runs = (routineId: string) => system.run.count({ where: { routineId } });
  const exists = async (id: string) => (await system.routine.count({ where: { id } })) === 1;

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    me = await runAsSystem("unused routines fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
  });
  beforeEach(async () => {
    jobs.cancel.mockClear();
    await system.routine.deleteMany({ where: { spaceId: me.spaceId } });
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

  it("says why each is no longer in use, and nothing about one that is", async () => {
    await pauseRoutines(system, me, null);
    await system.spaceMember.updateMany({
      where: { spaceId: me.spaceId },
      data: { routinesPausedAt: ago(3) },
    });
    await once("missed", ago(1));
    await resumeRoutines(system, me);
    await once("past", ago(5));
    // The run it was set for is no sign that it is still in use.
    await run(system, await once("ran", ago(5), { lastRunAt: ago(5) }), "completed");
    await add("ended", { endsAt: ago(1) });
    await add("failing", { failurePaused: true });
    await add("off", { updatedAt: ago(31) });
    await once("ahead", ago(-5));
    await add("just off");
    await add("on", { active: true, updatedAt: ago(31) });
    await add("restored with its bot", { resumeOnRestore: true, updatedAt: ago(31) });
    await add("someone else's", { userId: "gone", updatedAt: ago(31) });
    await run(system, (await add("running", { updatedAt: ago(31) })).id, "queued");
    // Its one retry starts up to an hour after it fails, or later when jobs are behind.
    const failed = await once("retrying", ago(1), { lastRunAt: ago(1) });
    await run(system, failed, "failed", { updatedAt: ago(1.1 / 24) });

    expect(await reasons()).toEqual({
      missed: "missed",
      past: "past",
      ran: "past",
      ended: "ended",
      failing: "failing",
      off: "off",
    });
  });

  it("keeps the time a one-time routine was last set for", async () => {
    const at = ago(-5);
    const id = await once("call", at);
    const [routine] = await as().list({ botId: me.botId });
    expect(routine).toMatchObject({ onceAt: at.toISOString(), unused: null });

    const runAt = ago(-6).toISOString();
    await as().update({ routineId: id, active: true, runAt });
    const off = await as().update({ routineId: id, active: false });
    expect(off).toMatchObject({ onceAt: runAt, nextRunAt: null });

    // The next time of a repeating one is not a time anybody set it for.
    const { id: daily } = await add("daily", { active: true, nextRunAt: at });
    const data = { active: false, crons: ["@once"], nextRunAt: null };
    const turned = await system.routine.update({ where: { id: daily }, data });
    expect(turned.onceAt).toBeNull();
  });

  it.each<[string, Partial<Prisma.RoutineUncheckedCreateInput>, number]>([
    ["repeating", { active: true, nextRunAt: ago(-1), lastRunAt: ago(1) }, 7],
    ["one-time", { crons: ["@once"], lastRunAt: ago(1) }, 3],
  ])("keeps a %s one that chat set for a time still ahead", async (_name, data, days) => {
    const { id } = await add("moved", data);
    const runAt = ago(-days).toISOString();
    expect(await setInChat(id, runAt)).toMatchObject({ ok: true, active: true, nextRunAt: runAt });

    const off = await as().update({ routineId: id, active: false });
    expect(off).toMatchObject({ active: false, onceAt: runAt, unused: null });
    const { updatedAt } = await system.routine.findUniqueOrThrow({ where: { id } });
    const asStored = { routineId: id, updatedAt: updatedAt.toISOString() };
    expect(await as().removeUnused(asStored)).toEqual({ removed: false });
    expect(await exists(id)).toBe(true);
    const on = await as().update({ routineId: id, active: true, runAt });
    expect(on).toMatchObject({ active: true, nextRunAt: runAt });
  });

  it("turns on one that ran, then missed the next time chat set it for, to run once", async () => {
    const { id } = await add("moved", { crons: ["@once"], lastRunAt: ago(5) });
    const [missedAt, runAt] = [ago(1), ago(-1).toISOString()];
    expect(await setInChat(id, runAt)).toMatchObject({ active: true });
    await system.routine.update({ where: { id }, data: { nextRunAt: missedAt } });
    await pauseRoutines(system, me, null);
    await wake(id, missedAt);
    await resumeRoutines(system, me);

    await expect(as().update({ routineId: id, active: true })).rejects.toThrow("Add a run time");
    const again = () => as().update({ routineId: id, active: true, runAt });
    const devices = await Promise.allSettled([again(), again()]);
    expect(devices.map(({ status }) => status)).toContain("fulfilled");
    await wake(id, missedAt);
    expect(await runs(id)).toBe(0);

    const due = new Date();
    await system.routine.update({ where: { id }, data: { nextRunAt: due } });
    await Promise.allSettled([wake(id, due), wake(id, due)]);
    await expect(again()).rejects.toThrow("already ran");
    expect(await runs(id)).toBe(1);
  });

  it.each([
    ["at", 0],
    ["a moment before", 900],
  ])("never turns on again one that started %s its time", async (_name, early) => {
    const at = new Date(Date.now() + early);
    const { id } = await add("call", { crons: ["@once"], active: true, nextRunAt: at });
    await wake(id, at);
    expect(await runs(id)).toBe(1);
    const again = as().update({ routineId: id, active: true, runAt: ago(-1).toISOString() });
    await expect(again).rejects.toThrow("already ran");
  });

  it("keeps one that is off but was run by hand in the last 30 days", async () => {
    const { id } = await add("by hand", { updatedAt: ago(40) });
    await run(system, id, "completed", { createdAt: ago(31) });
    const shown = await unused(id);
    const { runId } = await as().testRun({ routineId: id });
    await system.run.update({ where: { id: runId }, data: { status: "completed" } });
    expect(await reasons()).toEqual({ "by hand": undefined });
    expect(await as().removeUnused(shown)).toEqual({ removed: false });
    expect(await exists(id)).toBe(true);
  });

  it("deletes only one that is still as it was shown", async () => {
    const [gone, renamed, left] = [
      await once("gone", ago(1)),
      await once("renamed", ago(1)),
      await once("left", ago(1)),
    ];
    const shown = await unused(renamed);
    await as().update({ routineId: renamed, name: "New name" });
    expect(await as().removeUnused(shown)).toEqual({ removed: false });
    expect(jobs.cancel).not.toHaveBeenCalled();
    expect(await as().removeUnused(await unused(gone))).toEqual({ removed: true });
    // What deleting any routine leaves: no job for it, and a line in its chat.
    expect(jobs.cancel).toHaveBeenCalledExactlyOnceWith(routineJobKey(gone));
    const { threadId } = me;
    const last = await system.message.findFirst({ where: { threadId }, orderBy: { seq: "desc" } });
    expect(last?.blocks).toMatchObject([
      { kind: "routine_event", change: "deleted", name: "gone" },
    ]);
    const mine = await unused(left);
    for (const other of [{ userId: "stranger" }, { spaceId: "another" }])
      await expect(as(other).removeUnused(mine)).rejects.toThrow();
    expect(await Promise.all([gone, renamed, left].map(exists))).toEqual([false, true, true]);
  });

  it.each<[string, (tx: Prisma.TransactionClient, id: string) => Promise<unknown>]>([
    ["is turned on", (tx, id) => tx.routine.update({ where: { id }, data: { active: true } })],
    ["starts running", (tx, id) => run(tx, id, "queued")],
  ])("keeps one that %s while it is being deleted", async (_name, change) => {
    const { id } = await add("daily", { updatedAt: ago(31) });
    const shown = await unused(id);
    let removing: Promise<unknown> | undefined;
    await system.$transaction(async (tx) => {
      await change(tx, id);
      removing = as().removeUnused(shown);
      await delay(200);
    });
    expect(await removing).toEqual({ removed: false });
    expect(await exists(id)).toBe(true);
  });
});
