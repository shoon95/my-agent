import { randomUUID } from "node:crypto";
import type { BackgroundJob } from "@rakazo/adapter-kit";
import { ONCE_ROUTINE_CRON } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  appendEvent,
  asSystem,
  createDb,
  pauseRoutines,
  provisionMessagingIdentity,
  resumeRoutines,
  routinePause,
  runAsSystem,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunExecutor } from "../runs/executor/executor.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("pausing every routine at once (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  let executor: ReturnType<typeof createRunExecutor>;
  const address = `routine-pause-${randomUUID()}@rakazo.test`;
  const other = `routine-pause-other-${randomUUID()}`;
  const at = (day: number, hour: number) => new Date(Date.UTC(2030, 0, day, hour));
  /** What the watched app sent, and what happens while it is being asked. */
  let sent: Array<{ at: Date; id: string }> = [];
  let duringPoll: () => Promise<unknown> = async () => undefined;
  const mcpEvents = {
    stillAuthorized: async () => true,
    // As a real server does: without a cursor it starts from now, with one it gives what came since.
    poll: async (_routine: unknown, _event: unknown, previous?: { cursor: string | null }) => {
      const events = sent.filter(({ at }) => at.getTime() <= Date.now());
      await duringPoll();
      return {
        revision: 1,
        cursor: String(events.length),
        truncated: false,
        hasMore: false,
        nextPollMs: 0,
        events: events
          .slice(previous?.cursor == null ? events.length : Number(previous.cursor))
          .map(({ at, id }) => ({ eventId: id, timestamp: at.toISOString(), data: `"${id}"` })),
      };
    },
  };
  const jobs = {
    enqueue: async (_job: BackgroundJob) => undefined,
    enqueueIn: async () => undefined,
    enqueueManyIn: async () => undefined,
    cancelIn: async () => undefined,
    cancel: async () => undefined,
    close: async () => undefined,
  };

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const { userId, spaceId, botId, threadId } = await runAsSystem("routine pause fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    identity = { userId, spaceId, botId, threadId };
    executor = createRunExecutor({
      prisma: system,
      jobs,
      mcpEvents,
      events: {
        append: (input: Parameters<typeof appendEvent>[1]) => appendEvent(system, input),
        notify: async () => undefined,
      },
    } as unknown as Parameters<typeof createRunExecutor>[0]);
  });
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: at(1, 8) });
    sent = [];
    duringPoll = async () => undefined;
    await system.spaceMember.updateMany({
      where: { spaceId: identity.spaceId },
      data: { routinesPausedAt: null, routinesResumeAt: null },
    });
  });
  afterAll(async () => {
    if (identity) {
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: identity.spaceId } });
      await system.user.deleteMany({ where: { id: { in: [identity.userId, other] } } });
    }
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  const daily = (data: Partial<Prisma.RoutineUncheckedCreateInput> = {}) =>
    system.routine.create({
      data: {
        ...identity,
        name: "digest",
        prompt: "Summarize the inbox",
        crons: ["0 9 * * *"],
        active: true,
        nextRunAt: at(1, 9),
        ...data,
      },
    });
  const stored = (id: string) => system.routine.findUniqueOrThrow({ where: { id } });
  const runs = (id: string) => system.run.count({ where: { routineId: id } });
  /** The wakeup the queue holds for the routine's next time, delivered at `now`. */
  const wake = async (id: string, now: Date) => {
    vi.setSystemTime(now);
    const due = (await stored(id)).nextRunAt;
    if (due) await executor.wakeRoutine(id, due.toISOString());
  };

  it("runs nothing while paused, then only the ones that were on, once each", async () => {
    const on = [await daily(), await daily({ name: "standup" })];
    const off = await daily({ name: "off", active: false, nextRunAt: null });
    await pauseRoutines(system, identity, null);

    for (const day of [1, 2, 3]) for (const { id } of on) await wake(id, at(day, 9));
    expect(await Promise.all(on.map(({ id }) => runs(id)))).toEqual([0, 0]);

    vi.setSystemTime(at(3, 10));
    await resumeRoutines(system, identity);
    for (const { id } of on)
      expect(await stored(id)).toMatchObject({
        active: true,
        nextRunAt: at(4, 9),
        lastRunAt: null,
      });
    expect(await stored(off.id)).toMatchObject({ active: false, updatedAt: off.updatedAt });

    for (const { id } of [...on, off]) await wake(id, at(4, 9));
    expect(await Promise.all([...on, off].map(({ id }) => runs(id)))).toEqual([1, 1, 0]);
  });

  it("resumes by itself on the chosen day, also when the server was off that day", async () => {
    const kept = await daily();
    const late = await daily({ name: "late" });
    await pauseRoutines(system, identity, at(3, 0));

    for (const now of [at(1, 9), at(2, 9), at(3, 9)]) await wake(kept.id, now);
    expect(await runs(kept.id)).toBe(1);

    // Off from before the first time due while paused until after the one due since it ended.
    await wake(late.id, at(3, 10));
    expect(await runs(late.id)).toBe(0);
    expect((await stored(late.id)).nextRunAt).toEqual(at(3, 9));
    await wake(late.id, at(3, 10));
    expect(await runs(late.id)).toBe(1);
    expect((await stored(late.id)).nextRunAt).toEqual(at(4, 9));
  });

  it("never makes up for a one-time routine due while paused", async () => {
    const once = await daily({ crons: [ONCE_ROUTINE_CRON] });
    await pauseRoutines(system, identity, null);
    await wake(once.id, at(1, 9));
    await resumeRoutines(system, identity);

    await wake(once.id, at(2, 9));
    expect(await runs(once.id)).toBe(0);
    expect(await stored(once.id)).toMatchObject({ active: false, nextRunAt: null });
  });

  it("leaves another member's routine on the same bot running", async () => {
    const { spaceId } = identity;
    await system.user.create({ data: { id: other, name: "Other", email: `${other}@rakazo.test` } });
    // Joining the organization joins its Space too.
    await system.member.create({
      data: {
        id: other,
        organizationId: spaceId,
        userId: other,
        role: "member",
        createdAt: at(1, 0),
      },
    });
    const theirs = await daily({ userId: other });
    await pauseRoutines(system, identity, null);
    expect(await routinePause(system, { spaceId, userId: other })).toBeNull();

    await wake(theirs.id, at(1, 9));
    expect(await runs(theirs.id)).toBe(1);
  });

  it("skips a routine paused just after it was due and woken late", async () => {
    const routine = await daily();
    vi.setSystemTime(at(1, 9).getTime() + 1_000);
    await pauseRoutines(system, identity, null);
    await wake(routine.id, new Date(at(1, 9).getTime() + 5_000));
    expect(await runs(routine.id)).toBe(0);
    expect(await stored(routine.id)).toMatchObject({ active: true, nextRunAt: at(2, 9) });
  });

  it("keeps when it began when only its end changes", async () => {
    const routine = await daily();
    await pauseRoutines(system, identity, null);
    vi.setSystemTime(at(1, 10));
    await pauseRoutines(system, identity, at(3, 0));
    // The server was off all along, so the first time due while paused is only now delivered.
    await wake(routine.id, at(3, 1));
    expect(await runs(routine.id)).toBe(0);
  });

  it("runs what is due the moment it ends, also when the server was off then", async () => {
    const routine = await daily();
    await pauseRoutines(system, identity, at(3, 9));
    await wake(routine.id, at(3, 10));
    expect(await runs(routine.id)).toBe(0);
    expect((await stored(routine.id)).nextRunAt).toEqual(at(3, 9));
    await wake(routine.id, at(3, 10));
    expect(await runs(routine.id)).toBe(1);
  });

  const eventWatch = (everyMinutes: number) =>
    daily({
      crons: [],
      nextRunAt: at(1, 9),
      watch: { everyMinutes, kind: "mcp", mcpEvent: { serverId: "s", name: "mail" } },
    });
  const minute = (minutes: number) => new Date(at(1, 9).getTime() + minutes * 60_000);

  it.each<[string, number, Array<[number, string]>, string[]]>([
    [
      "leaves out what came during a pause between two checks",
      60,
      [
        [0, "check"],
        [10, "pause"],
        [20, "while paused"],
        [30, "resume"],
        [60, "check"],
        [120, "check"],
      ],
      [],
    ],
    [
      "runs on what came once it ended",
      60,
      [
        [0, "check"],
        [10, "pause"],
        [60, "check"],
        [70, "resume"],
        [90, "since"],
        [120, "check"],
        [180, "check"],
      ],
      ["since"],
    ],
    [
      "runs on what came before it and was not read yet",
      60,
      [
        [0, "check"],
        [5, "before"],
        [10, "pause"],
        [60, "check"],
        [70, "resume"],
        [120, "check"],
        [180, "check"],
      ],
      ["before"],
    ],
    [
      "runs on what came once it ended with a daily check",
      1440,
      [
        [0, "check"],
        [600, "pause"],
        [1440, "check"],
        [1500, "resume"],
        [1560, "since"],
        [2880, "check"],
        [4320, "check"],
      ],
      ["since"],
    ],
  ])("an app's events: %s", async (_name, everyMinutes, steps, started) => {
    const { id } = await eventWatch(everyMinutes);
    for (const [minutes, step] of steps) {
      vi.setSystemTime(minute(minutes));
      if (step === "pause") await pauseRoutines(system, identity, null);
      else if (step === "resume") await resumeRoutines(system, identity);
      else if (step === "check") await wake(id, minute(minutes));
      else sent.push({ at: minute(minutes), id: step });
    }
    const prompts = await system.task.findMany({
      where: { runs: { some: { routineId: id } } },
      select: { prompt: true },
    });
    expect(prompts).toEqual(
      started.map((event) => ({ prompt: expect.stringContaining(`"payload":"\\"${event}\\""`) })),
    );
    expect(prompts).toHaveLength(started.length);
  });

  it("starts nothing when paused while a watch is checking, and keeps what it found", async () => {
    const { id } = await eventWatch(60);
    await wake(id, minute(0));
    sent.push({ at: minute(5), id: "before" });
    duringPoll = () => pauseRoutines(system, identity, null);
    await wake(id, minute(60));
    expect(await runs(id)).toBe(0);

    duringPoll = async () => undefined;
    vi.setSystemTime(minute(70));
    await resumeRoutines(system, identity);
    for (const minutes of [70, 130]) await wake(id, minute(minutes));
    expect(await runs(id)).toBe(1);
  });

  it("does not retry a failed run while paused", async () => {
    const routine = await daily();
    await wake(routine.id, at(1, 9));
    const failed = await system.run.findFirstOrThrow({ where: { routineId: routine.id } });
    await system.run.update({ where: { id: failed.id }, data: { status: "failed" } });
    await pauseRoutines(system, identity, null);
    await executor.retryRoutineRun(failed.id);
    expect(await runs(routine.id)).toBe(1);
  });
});
