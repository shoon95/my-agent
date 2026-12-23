import type { PrismaClient } from "../database/client.js";

type RoutineOwner = { spaceId: string; userId: string };
type Members = Pick<PrismaClient, "spaceMember">;

/** When all of an owner's routines are paused: from its start until before its end, if it has one. */
export type RoutinePause = { from: Date; until: Date | null };

export function inRoutinePause(pause: RoutinePause | null | undefined, at: Date): boolean {
  return Boolean(pause && at >= pause.from && (!pause.until || at < pause.until));
}

type StoredPause = { routinesPausedAt: Date | null; routinesResumeAt: Date | null };
const storedPause = { routinesPausedAt: true, routinesResumeAt: true } as const;
const readPause = (member: StoredPause | null): RoutinePause | null =>
  member?.routinesPausedAt
    ? { from: member.routinesPausedAt, until: member.routinesResumeAt }
    : null;

/** The owner's pause of all their routines in a Space: the one in effect or else the last one. */
export async function lastRoutinePause(db: Members, { spaceId, userId }: RoutineOwner) {
  return readPause(
    await db.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId, userId } },
      select: storedPause,
    }),
  );
}

/** `lastRoutinePause` for several owners in one Space, by user ID. */
export async function lastRoutinePauses(db: Members, spaceId: string, userIds: string[]) {
  const members = await db.spaceMember.findMany({
    where: { spaceId, userId: { in: userIds } },
    select: { userId: true, ...storedPause },
  });
  return new Map(members.map((member) => [member.userId, readPause(member)]));
}

/**
 * The owner's pause when it covers something due at `dueAt`, or null. It covers what was due while
 * it lasted, so nothing is made up for once it ends, and what would start while it lasts. No job
 * ends it, so it ends on time even when the server was off.
 */
export async function routinePause(
  db: Members,
  owner: RoutineOwner,
  dueAt = new Date(),
): Promise<RoutinePause | null> {
  const pause = await lastRoutinePause(db, owner);
  // A wakeup can come a moment early, so what starts counts from the time it is due.
  const startsAt = new Date(Math.max(Date.now(), dueAt.getTime()));
  return inRoutinePause(pause, dueAt) || inRoutinePause(pause, startsAt) ? pause : null;
}

/** Pauses every routine the user owns in the Space until a time or, with null, until resumed. */
export async function pauseRoutines(db: Members, owner: RoutineOwner, until: Date | null) {
  const now = new Date();
  // Already paused: only its end changes, so what it has covered so far stays covered.
  const { count } = await db.spaceMember.updateMany({
    where: ongoing(owner, now),
    data: { routinesResumeAt: until },
  });
  if (count) return;
  await db.spaceMember.updateMany({
    where: { spaceId: owner.spaceId, userId: owner.userId },
    data: { routinesPausedAt: now, routinesResumeAt: until },
  });
}

/** Ends the pause now. No routine's own on or off changed while it lasted. */
export async function resumeRoutines(db: Members, owner: RoutineOwner) {
  const now = new Date();
  await db.spaceMember.updateMany({
    where: ongoing(owner, now),
    data: { routinesResumeAt: now },
  });
}

function ongoing({ spaceId, userId }: RoutineOwner, now: Date) {
  return {
    spaceId,
    userId,
    routinesPausedAt: { not: null },
    OR: [{ routinesResumeAt: null }, { routinesResumeAt: { gt: now } }],
  };
}
