import type { Actor, UnusedRoutine } from "@rakazo/contracts";
import { ACTIVE_RUN_STATUSES, isOneShotRoutineCrons, ONCE_ROUTINE_CRON } from "@rakazo/core";
import type { PrismaClient, RoutinePause } from "@rakazo/db";
import {
  IsolationError,
  inRoutinePause,
  lastRoutinePause,
  routineActorVisibleWhere,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";

const UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
/** A failed one-time run, off by then, waits up to an hour for its retry, or longer behind jobs. */
const RETRY_WAIT_MS = 2 * 60 * 60 * 1000;

type RoutineState = {
  active: boolean;
  crons: string[];
  onceAt: Date | null;
  lastRunAt: Date | null;
  endsAt: Date | null;
  failurePaused: boolean;
  resumeOnRestore: boolean;
  updatedAt: Date;
};

/** Why a routine looks no longer in use, given its owner's last pause, or null. Decided only here. */
export function routineUnusedReason(
  routine: RoutineState,
  pause: RoutinePause | null,
  now: Date,
): UnusedRoutine["reason"] | null {
  // One marked to resume turns back on once its bot's restore finishes.
  if (routine.active || routine.resumeOnRestore) return null;
  if (isOneShotRoutineCrons(routine.crons)) {
    const { onceAt, lastRunAt } = routine;
    // A time still ahead counts even for one that ran before: chat can set it again.
    if (onceAt && onceAt > now) return null;
    const ran = onceAt && lastRunAt && lastRunAt >= onceAt;
    if (onceAt && !ran && inRoutinePause(pause, onceAt)) return "missed";
    if (onceAt || lastRunAt) return "past";
  }
  if (routine.endsAt && routine.endsAt <= now) return "ended";
  if (routine.failurePaused) return "failing";
  return routine.updatedAt < new Date(now.getTime() - UNUSED_MS) ? "off" : null;
}

/** The viewer's own routines that look no longer in use, by ID, going by their runs too. */
export async function unusedRoutines(
  db: Pick<PrismaClient, "run" | "spaceMember">,
  actor: Actor,
  rows: Array<RoutineState & { id: string; userId: string }>,
): Promise<Map<string, UnusedRoutine>> {
  const now = new Date();
  // A pause only changes the reason, never whether there is one.
  const likely = rows.filter(
    (row) => row.userId === actor.userId && routineUnusedReason(row, null, now),
  );
  if (likely.length === 0) return new Map();
  const off = likely.filter((row) => routineUnusedReason(row, null, now) === "off");
  const [pause, runs] = await Promise.all([
    lastRoutinePause(db, actor),
    db.run.findMany({
      where: {
        routineId: { in: likely.map(({ id }) => id) },
        OR: [
          { status: { in: [...ACTIVE_RUN_STATUSES] } },
          {
            status: "failed",
            retryOfRunId: null,
            updatedAt: { gt: new Date(now.getTime() - RETRY_WAIT_MS) },
            routine: { crons: { equals: [ONCE_ROUTINE_CRON] } },
          },
          // Off, but still run by hand; starting a run is the use, whenever it finishes.
          {
            routineId: { in: off.map(({ id }) => id) },
            createdAt: { gt: new Date(now.getTime() - UNUSED_MS) },
          },
        ],
      },
      distinct: ["routineId"],
      select: { routineId: true },
    }),
  ]);
  const inUse = new Set(runs.map(({ routineId }) => routineId));
  return new Map(
    likely.flatMap((row) => {
      const reason = inUse.has(row.id) ? null : routineUnusedReason(row, pause, now);
      return reason ? [[row.id, { reason, updatedAt: row.updatedAt.toISOString() }]] : [];
    }),
  );
}

/** Deletes the viewer's unused routine unless it changed since `updatedAt`; null when it is kept. */
export async function removeUnusedRoutine(
  prisma: PrismaClient,
  actor: Actor,
  { routineId, updatedAt }: { routineId: string; updatedAt: string },
) {
  return prisma.$transaction(async (tx) => {
    // Turning it on, editing it and starting a run all wait for this lock or are seen after it.
    await tx.$queryRaw`SELECT id FROM routines WHERE id = ${routineId} FOR UPDATE`;
    const routine = await tx.routine.findFirst({
      where: {
        id: routineId,
        spaceId: actor.spaceId,
        userId: actor.userId,
        AND: [routineActorVisibleWhere(actor.userId)],
      },
    });
    if (!routine) throw new IsolationError();
    const unused = (await unusedRoutines(tx, actor, [routine])).get(routineId);
    if (unused?.updatedAt !== updatedAt) return null;
    // Clearing the link from each of its runs can outlast the default five seconds.
    await tx.routine.delete({ where: { id: routineId } });
    return routine;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
}
