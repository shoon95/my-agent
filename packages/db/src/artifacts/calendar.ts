import type { CalendarRangeQuery, CalendarSource } from "@rakazo/adapter-kit";
import type {
  CalendarEntry,
  CalendarEntryStatus,
  CollectionField,
  CreateCalendarEntryInput,
  UpdateCalendarEntryInput,
} from "@rakazo/contracts";
import { CalendarEntryStatusSchema, COLLECTION_MAX_FIELDS } from "@rakazo/contracts";
import { ClientError, calendarOccurrences } from "@rakazo/core";
import { safeIsSpaceOwner, visibleBotWhere } from "../bots/bot-access.js";
import { routineActorVisibleWhere } from "../bots/member-threads.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { inRoutinePause, lastRoutinePauses } from "../spaces/routine-pause.js";
import type { ThreadEvents } from "../threads/events.js";
import type { CollectionActor } from "./collections.js";
import {
  CALENDAR_COLLECTION_KIND,
  CALENDAR_LOCATION_FIELD,
  DEFAULT_CALENDAR_FIELDS,
  DEFAULT_CALENDAR_VIEWS,
  ensureSystemCollection,
  readCollectionFields,
  readRecordValues,
  recordDisplayTitle,
} from "./collections.js";

const MAX_CALENDAR_RANGE_MS = 186 * 24 * 60 * 60 * 1000;
const MAX_CALENDAR_ROUTINES = 200;
const MAX_ROUTINE_OCCURRENCES = 500;
const MAX_COLLECTION_CALENDAR_ENTRIES = 500;
const COLLECTION_CALENDAR_BATCH_SIZE = 250;
const MAX_COLLECTION_CALENDAR_SCANNED_ROWS = 2000;

function memberVisibilityFilter(actor: { userId: string; spaceOnly?: boolean }) {
  return actor.spaceOnly
    ? { memberUserId: null }
    : { OR: [{ memberUserId: null }, { memberUserId: actor.userId }] };
}

function routineCalendarVisibilityWhere(query: {
  userId: string;
  spaceOnly?: boolean;
}): Prisma.RoutineWhereInput {
  if (query.spaceOnly) {
    return {
      OR: [
        { memberUserId: null, bot: { conversationMode: "shared" } },
        { memberUserId: null, thread: { groupId: { not: null } } },
      ],
    };
  }
  return routineActorVisibleWhere(query.userId);
}

function meetingSessionCalendarStatus(status: string): CalendarEntryStatus {
  if (status === "ended" || status === "closed" || status === "processing" || status === "ready") {
    return "done";
  }
  if (status === "failed") return "cancelled";
  return "planned";
}

function parseEntryStatus(raw: unknown): CalendarEntryStatus | null {
  const parsed = CalendarEntryStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** 누가 장소 칸의 id를 고르기 같은 다른 종류로 쓰고 있으면, 그 값은 장소가 아니다. */
const locationIsPlace = (fields: CollectionField[]) =>
  !fields.some(({ id, type }) => id === "location" && type !== "text");

function recordToCalendarEntry(
  record: {
    id: string;
    collectionId: string;
    values: unknown;
    startsAt: Date;
    endsAt: Date | null;
    allDay: boolean;
  },
  collectionFields: unknown,
  collectionKind: string | null,
): CalendarEntry {
  const fields = readCollectionFields(record.collectionId, collectionFields);
  const values = readRecordValues(record.id, record.values);
  const status = parseEntryStatus(values.status);
  const notes = typeof values.notes === "string" && values.notes.trim() ? values.notes : null;
  const place = locationIsPlace(fields) ? values.location : null;
  const location = typeof place === "string" ? place.trim() || null : null;
  return {
    id: `rec:${record.id}`,
    source: "collection",
    title: recordDisplayTitle(fields, values),
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt ? record.endsAt.toISOString() : null,
    allDay: record.allDay,
    status,
    notes,
    location,
    editable: collectionKind === CALENDAR_COLLECTION_KIND,
    collectionId: record.collectionId,
    recordId: record.id,
    routineId: null,
    botId: null,
    meetingSessionId: null,
  };
}

function createCollectionRecordsCalendarSource(prisma: PrismaClient): CalendarSource {
  return {
    id: "collection_records",
    async listEntries(query: CalendarRangeQuery): Promise<CalendarEntry[]> {
      const entries: CalendarEntry[] = [];
      let cursorId: string | undefined;
      let scanned = 0;

      while (
        entries.length < MAX_COLLECTION_CALENDAR_ENTRIES &&
        scanned < MAX_COLLECTION_CALENDAR_SCANNED_ROWS
      ) {
        const batchSize = Math.min(
          COLLECTION_CALENDAR_BATCH_SIZE,
          MAX_COLLECTION_CALENDAR_SCANNED_ROWS - scanned,
        );
        const rows = await prisma.collectionRecord.findMany({
          where: {
            spaceId: query.spaceId,
            archivedAt: null,
            startsAt: { not: null, lt: query.to },
            OR: [{ endsAt: { gt: query.from } }, { endsAt: null, startsAt: { gte: query.from } }],
            collection: {
              archivedAt: null,
              ...memberVisibilityFilter(query),
            },
          },
          include: {
            collection: {
              select: { id: true, fields: true, kind: true },
            },
          },
          orderBy: [{ startsAt: "asc" }, { id: "asc" }],
          ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          take: batchSize,
        });

        if (rows.length === 0) break;
        scanned += rows.length;
        cursorId = rows[rows.length - 1]!.id;

        for (const row of rows) {
          if (!row.startsAt) continue;
          const entry = recordToCalendarEntry(
            { ...row, startsAt: row.startsAt },
            row.collection.fields,
            row.collection.kind,
          );
          if (!query.includeCancelled && entry.status === "cancelled") continue;
          entries.push(entry);
          if (entries.length >= MAX_COLLECTION_CALENDAR_ENTRIES) break;
        }

        if (rows.length < batchSize) break;
      }

      return entries;
    },
  };
}

function createRoutinesCalendarSource(prisma: PrismaClient): CalendarSource {
  return {
    id: "routines",
    async listEntries(query: CalendarRangeQuery): Promise<CalendarEntry[]> {
      const spaceOwner = await safeIsSpaceOwner(prisma, {
        spaceId: query.spaceId,
        userId: query.userId,
      });
      const routines = await prisma.routine.findMany({
        where: {
          spaceId: query.spaceId,
          active: true,
          crons: { isEmpty: false },
          AND: [
            routineCalendarVisibilityWhere(query),
            { bot: visibleBotWhere(query.userId, spaceOwner) },
          ],
        },
        take: MAX_CALENDAR_ROUTINES,
        select: {
          id: true,
          botId: true,
          userId: true,
          name: true,
          crons: true,
          timezone: true,
          active: true,
          nextRunAt: true,
          endsAt: true,
          createdAt: true,
        },
      });

      const owners = [...new Set(routines.map((routine) => routine.userId))];
      const pauses = await lastRoutinePauses(prisma, query.spaceId, owners);
      const entries: CalendarEntry[] = [];
      for (const routine of routines) {
        const occurrences = calendarOccurrences(
          routine,
          query.from,
          query.to,
          MAX_ROUTINE_OCCURRENCES,
        );
        for (const occ of occurrences) {
          // Due while its owner had or has them all paused, it never runs.
          if (inRoutinePause(pauses.get(routine.userId), occ.startsAt)) continue;
          entries.push({
            id: `routine:${occ.routineId}:${occ.startsAt.toISOString()}`,
            source: "routine",
            title: occ.title,
            startsAt: occ.startsAt.toISOString(),
            endsAt: null,
            allDay: false,
            status: null,
            notes: null,
            location: null,
            editable: false,
            collectionId: null,
            recordId: null,
            routineId: occ.routineId,
            repeats: occ.repeats,
            botId: occ.botId,
            meetingSessionId: null,
          });
        }
      }
      entries.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
      return entries.slice(0, MAX_ROUTINE_OCCURRENCES);
    },
  };
}

function createMeetingsCalendarSource(prisma: PrismaClient): CalendarSource {
  return {
    id: "meetings",
    async listEntries(query: CalendarRangeQuery): Promise<CalendarEntry[]> {
      if (query.spaceOnly) return [];
      const [sessions, bookings] = await Promise.all([
        prisma.meetingSession.findMany({
          where: {
            spaceId: query.spaceId,
            userId: query.userId,
            scheduledFor: { gte: query.from, lt: query.to },
            status: { notIn: ["pending", "reserved"] },
          },
          select: {
            id: true,
            botId: true,
            platform: true,
            status: true,
            scheduledFor: true,
            closedAt: true,
          },
          orderBy: [{ scheduledFor: "asc" }],
          take: 200,
        }),
        prisma.meetingCalendarBooking.findMany({
          where: {
            startsAt: { gte: query.from, lt: query.to },
            connection: {
              spaceId: query.spaceId,
              userId: query.userId,
            },
          },
          select: {
            connectionId: true,
            eventId: true,
            sessionId: true,
            startsAt: true,
          },
          orderBy: [{ startsAt: "asc" }],
          take: 200,
        }),
      ]);

      const entries: CalendarEntry[] = [];
      const seenSessionIds = new Set<string>();

      for (const session of sessions) {
        if (!session.scheduledFor) continue;
        const status = meetingSessionCalendarStatus(session.status);
        if (!query.includeCancelled && status === "cancelled") continue;
        seenSessionIds.add(session.id);
        entries.push({
          id: `meeting:${session.id}`,
          source: "meeting",
          title: `Meeting (${session.platform})`,
          startsAt: session.scheduledFor.toISOString(),
          endsAt: session.closedAt ? session.closedAt.toISOString() : null,
          allDay: false,
          status,
          notes: null,
          location: null,
          editable: false,
          collectionId: null,
          recordId: null,
          routineId: null,
          botId: session.botId,
          meetingSessionId: session.id,
        });
      }

      for (const booking of bookings) {
        if (seenSessionIds.has(booking.sessionId)) continue;
        entries.push({
          id: `booking:${booking.connectionId}:${booking.eventId}`,
          source: "meeting_booking",
          title: "Scheduled meeting",
          startsAt: booking.startsAt.toISOString(),
          endsAt: null,
          allDay: false,
          status: "planned",
          notes: null,
          location: null,
          editable: false,
          collectionId: null,
          recordId: null,
          routineId: null,
          botId: null,
          meetingSessionId: booking.sessionId,
        });
      }

      return entries;
    },
  };
}

async function mergeCalendarSources(
  sources: readonly CalendarSource[],
  query: CalendarRangeQuery,
): Promise<CalendarEntry[]> {
  const results = await Promise.all(sources.map((source) => source.listEntries(query)));
  const merged = results.flat();
  merged.sort((a, b) => {
    const diff = new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime();
    if (diff !== 0) return diff;
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
  return merged;
}

export async function listWorkspaceCalendarRange(
  prisma: PrismaClient,
  actor: CollectionActor,
  input: { from: Date; to: Date; includeCancelled?: boolean },
  extraSources: readonly CalendarSource[] = [],
): Promise<CalendarEntry[]> {
  const span = input.to.getTime() - input.from.getTime();
  if (span <= 0) {
    throw new ClientError("BAD_REQUEST", "Calendar range end must be after start");
  }
  if (span > MAX_CALENDAR_RANGE_MS) {
    throw new ClientError("BAD_REQUEST", "Calendar range must be at most 186 days");
  }
  const sources: CalendarSource[] = [
    createCollectionRecordsCalendarSource(prisma),
    createRoutinesCalendarSource(prisma),
    createMeetingsCalendarSource(prisma),
    ...extraSources,
  ];
  return mergeCalendarSources(sources, {
    spaceId: actor.spaceId,
    userId: actor.userId,
    spaceOnly: actor.spaceOnly,
    from: input.from,
    to: input.to,
    includeCancelled: input.includeCancelled,
  });
}

/** 달력 모음을 찾거나 만든다. 겹쳐 만들 때의 복구가 트랜잭션 안에서는 되지 않으니 밖에서 부른다. */
export const ensureCalendarCollection = (
  prisma: PrismaClient,
  actor: CollectionActor,
  memberUserId: string | null,
) =>
  ensureSystemCollection(prisma, actor, {
    kind: CALENDAR_COLLECTION_KIND,
    name: "Calendar",
    icon: "calendar",
    memberUserId,
    fields: DEFAULT_CALENDAR_FIELDS,
    views: DEFAULT_CALENDAR_VIEWS,
  });

/**
 * 장소 칸이 없던 달력은 장소를 처음 적을 때 칸을 더한다. 한 문장으로 지금의 칸 뒤에 붙이므로 여럿이 함께
 * 적어도 칸은 하나이고, 그사이 바뀐 다른 칸도 남는다. 칸이 이미 상한이면 더하지 않는다. 장소는 저장되고 일정에
 * 보이며, 표에만 칸이 없다. 같은 id를 다른 종류로 쓰는 칸이 있으면 그 값을 덮지 않게 거절한다. 그사이 생긴 칸도
 * 보도록 더한 뒤에 다시 읽어 확인한다.
 */
async function ensureLocationField(prisma: PrismaClient, calendarId: string): Promise<void> {
  const field = JSON.stringify([CALENDAR_LOCATION_FIELD]);
  const same = JSON.stringify([{ id: CALENDAR_LOCATION_FIELD.id }]);
  await prisma.$executeRaw`
    UPDATE collections SET fields = fields || ${field}::jsonb, "updatedAt" = now()
    WHERE id = ${calendarId} AND NOT fields @> ${same}::jsonb
      AND jsonb_array_length(fields) < ${COLLECTION_MAX_FIELDS}`;
  const { fields } = await prisma.collection.findUniqueOrThrow({
    where: { id: calendarId },
    select: { fields: true },
  });
  if (!locationIsPlace(readCollectionFields(calendarId, fields)))
    throw new ClientError(
      "CONFLICT",
      "This calendar already has a location field that is not text. Make it a text field to save a place.",
    );
}

export async function createWorkspaceCalendarEntry(
  prisma: PrismaClient,
  actor: CollectionActor,
  input: CreateCalendarEntryInput,
  options?: { memberUserId?: string | null; events?: ThreadEvents },
): Promise<CalendarEntry> {
  const startsAt = new Date(input.startsAt);
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  if (endsAt && endsAt.getTime() < startsAt.getTime()) {
    throw new ClientError("BAD_REQUEST", "End time must be after start time");
  }

  const memberUserId = options?.memberUserId ?? (actor.privateWritesOnly ? actor.userId : null);
  const calendarCollection = await ensureCalendarCollection(prisma, actor, memberUserId);
  if (input.location) await ensureLocationField(prisma, calendarCollection.id);

  const values: Record<string, unknown> = {
    title: input.title,
    status: input.status ?? "planned",
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.location ? { location: input.location } : {}),
  };

  const row = await prisma.collectionRecord.create({
    data: {
      spaceId: actor.spaceId,
      collectionId: calendarCollection.id,
      values: values as Prisma.InputJsonValue,
      startsAt,
      endsAt,
      allDay: input.allDay ?? false,
      createdByBotId: actor.botId ?? null,
      createdByUserId: actor.botId ? null : actor.userId,
    },
  });

  await options?.events?.publishSpaceChange?.(actor.spaceId, "collections");
  return recordToCalendarEntry(
    { ...row, startsAt },
    calendarCollection.fields,
    calendarCollection.kind,
  );
}

export async function updateWorkspaceCalendarEntry(
  prisma: PrismaClient,
  actor: CollectionActor,
  input: UpdateCalendarEntryInput,
  events?: ThreadEvents,
): Promise<CalendarEntry> {
  const existing = await prisma.collectionRecord.findFirst({
    where: {
      id: input.recordId,
      spaceId: actor.spaceId,
      archivedAt: null,
      collection: {
        archivedAt: null,
        ...memberVisibilityFilter(actor),
      },
    },
    include: {
      collection: { select: { id: true, fields: true, kind: true, memberUserId: true } },
    },
  });
  if (!existing) throw new ClientError("NOT_FOUND", "Calendar entry not found");
  if (actor.privateWritesOnly && existing.collection.memberUserId === null) {
    throw new ClientError("FORBIDDEN", "Private chats can only modify private calendar entries");
  }
  if (existing.collection.kind !== CALENDAR_COLLECTION_KIND) {
    throw new ClientError("BAD_REQUEST", "Only calendar entries can be edited from the calendar");
  }

  const nextStartsAt = input.startsAt !== undefined ? new Date(input.startsAt) : existing.startsAt;
  const nextEndsAt =
    input.endsAt !== undefined ? (input.endsAt ? new Date(input.endsAt) : null) : existing.endsAt;
  if (!nextStartsAt) {
    throw new ClientError("BAD_REQUEST", "Calendar entry requires a start time");
  }
  if (nextEndsAt && nextEndsAt.getTime() < nextStartsAt.getTime()) {
    throw new ClientError("BAD_REQUEST", "End time must be after start time");
  }

  if (input.location) await ensureLocationField(prisma, existing.collection.id);
  const fields = readCollectionFields(existing.collection.id, existing.collection.fields);
  const setsPlace = input.location || (input.location === null && locationIsPlace(fields));
  const currentValues = readRecordValues(existing.id, existing.values);
  const nextValues: Record<string, unknown> = {
    ...currentValues,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(setsPlace ? { location: input.location } : {}),
  };

  const updated = await prisma.collectionRecord.update({
    where: { id: existing.id },
    data: {
      values: nextValues as Prisma.InputJsonValue,
      startsAt: nextStartsAt,
      endsAt: nextEndsAt,
      ...(input.allDay !== undefined ? { allDay: input.allDay } : {}),
    },
  });

  await events?.publishSpaceChange?.(actor.spaceId, "collections");
  return recordToCalendarEntry(
    { ...updated, startsAt: nextStartsAt },
    existing.collection.fields,
    existing.collection.kind,
  );
}

export async function deleteWorkspaceCalendarEntry(
  prisma: PrismaClient,
  actor: CollectionActor,
  recordId: string,
  events?: ThreadEvents,
): Promise<{ ok: true }> {
  const existing = await prisma.collectionRecord.findFirst({
    where: {
      id: recordId,
      spaceId: actor.spaceId,
      archivedAt: null,
      collection: {
        archivedAt: null,
        ...memberVisibilityFilter(actor),
      },
    },
    select: { id: true, collection: { select: { kind: true, memberUserId: true } } },
  });
  if (!existing) throw new ClientError("NOT_FOUND", "Calendar entry not found");
  if (actor.privateWritesOnly && existing.collection.memberUserId === null) {
    throw new ClientError("FORBIDDEN", "Private chats can only modify private calendar entries");
  }
  if (existing.collection.kind !== CALENDAR_COLLECTION_KIND) {
    throw new ClientError("BAD_REQUEST", "Only calendar entries can be deleted from the calendar");
  }

  await prisma.collectionRecord.update({
    where: { id: existing.id },
    data: { archivedAt: new Date() },
  });
  await events?.publishSpaceChange?.(actor.spaceId, "collections");
  return { ok: true };
}
