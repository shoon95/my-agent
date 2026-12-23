import { CALENDAR_COLLECTION_KIND, hasLab } from "@rakazo/contracts";
import type { CalendarBusy } from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { runAsTenant } from "../database/row-security.js";
import { soloSpaces } from "../people/person-links.js";
import { spacePaused } from "../spaces/space-pause.js";

/** 넘으면 잘라 읽지 않고 멈춘다. 잘린 일정은 비어 있는 시간으로 보인다. */
const MAX_BUSY_ENTRIES = 500;
/** 종일 일정은 시각이 닿는 날 전체라, 날짜 밖의 시각도 읽는다. */
const MARGIN_MS = 48 * 60 * 60 * 1000;

type UnreadableCalendar =
  | "account_off"
  | "calendar_off"
  | "shared_space"
  | "space_paused"
  | "too_many";
type CalendarReader = Pick<
  PrismaClient,
  "user" | "space" | "collectionRecord" | "meetingSession" | "meetingCalendarBooking"
>;

/**
 * 한 사람의 달력 화면에 있는 일정과 회의의 시작과 끝을 그 사람의 권한으로 읽는다. 봇의 예약은 뺀다.
 *
 * 제목과 메모는 읽지 않는다. 취소했다는 표시도 그 칸에 함께 암호화돼 있어서 취소한 일정도 바쁨으로
 * 나온다. 지운 일정은 나오지 않는다. 읽지 못한 까닭은 본인에게만 알린다.
 *
 * 트랜잭션을 주면 그것을 연 쪽의 권한으로 읽는다. 읽는 범위는 아래 조건이 정하므로 같다.
 */
export function readCalendarBusy(
  prisma: CalendarReader,
  person: { userId: string; spaceId: string },
  range: { from: Date; to: Date },
  calendarForEveryone: boolean,
): Promise<{ busy: CalendarBusy[] } | { unreadable: UnreadableCalendar }> {
  const { userId, spaceId } = person;
  return runAsTenant(person, async () => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { deactivatedAt: true, labs: true },
    });
    if (!user || user.deactivatedAt) return { unreadable: "account_off" };
    if (!calendarForEveryone && !hasLab(user.labs, "calendar"))
      return { unreadable: "calendar_off" };
    if (!(await soloSpaces(prisma, userId, [spaceId])).has(spaceId))
      return { unreadable: "shared_space" };
    if (await spacePaused(prisma, spaceId)) return { unreadable: "space_paused" };

    const from = new Date(range.from.getTime() - MARGIN_MS);
    const to = new Date(range.to.getTime() + MARGIN_MS);
    const during = { gte: from, lt: to };
    const take = MAX_BUSY_ENTRIES + 1;
    const [records, sessions, bookings] = await Promise.all([
      prisma.collectionRecord.findMany({
        where: {
          spaceId,
          archivedAt: null,
          startsAt: { lt: to },
          OR: [{ endsAt: { gt: from } }, { startsAt: { gte: from } }],
          collection: {
            kind: CALENDAR_COLLECTION_KIND,
            OR: [{ memberUserId: null }, { memberUserId: userId }],
          },
        },
        select: { startsAt: true, endsAt: true, allDay: true },
        take,
      }),
      prisma.meetingSession.findMany({
        where: {
          spaceId,
          userId,
          scheduledFor: during,
          status: { notIn: ["pending", "reserved", "failed"] },
        },
        select: { scheduledFor: true, closedAt: true },
        take,
      }),
      prisma.meetingCalendarBooking.findMany({
        where: { startsAt: during, connection: { spaceId, userId } },
        select: { startsAt: true },
        take,
      }),
    ]);
    const busy = [
      ...records,
      ...sessions.map((meeting) => ({ startsAt: meeting.scheduledFor, endsAt: meeting.closedAt })),
      ...bookings,
    ].flatMap(({ startsAt, ...entry }): CalendarBusy[] =>
      startsAt ? [{ endsAt: null, allDay: false, ...entry, startsAt }] : [],
    );
    return busy.length > MAX_BUSY_ENTRIES ? { unreadable: "too_many" } : { busy };
  });
}
