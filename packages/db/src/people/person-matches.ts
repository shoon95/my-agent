import { randomInt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { MatchRefusal, MatchRequest, PersonMatch } from "@rakazo/contracts";
import type { CalendarBusy, ClientErrorKind } from "@rakazo/core";
import { ClientError, canAskForDays, pickSlots, requestedDays, sharedStarts } from "@rakazo/core";
import { ensureCalendarCollection } from "../artifacts/calendar.js";
import { readCalendarBusy } from "../artifacts/calendar-busy.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem, runAsTenant } from "../database/row-security.js";
import { loadSpaceContentKeys } from "../encryption/content-encryption.js";
import { SpacePausedError, spaceTakesWork } from "../spaces/spaces.js";
import type { ThreadEvents } from "../threads/events.js";
import { changePeople, connectionNotFound, FORGOTTEN_MATCH, lockLink } from "./person-links.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_FOR_MS = 2 * DAY_MS;
const KEPT_FOR_MS = 7 * DAY_MS;
/** 최근 24시간. 취소한 것도 센다. */
const MAX_DAILY_TO_ONE_PERSON = 2;
const MAX_DAILY = 5;

type Tx = Prisma.TransactionClient;
type Side = { userId: string; spaceId: string };
type Range = Parameters<typeof readCalendarBusy>[2];

const refusal = (kind: ClientErrorKind, message: string, code: MatchRefusal) =>
  new ClientError(kind, message, code);

/**
 * 받은 사람이 아직 답할 수 있는 요청. 끊긴 것, 만료된 것, 끝낸 것은 없는 것과 같다. 달력을 읽는 함수는
 * 누가 부르는지 묻지 않으므로, 읽기 바로 앞과 연결을 잠근 뒤에 모두 이것으로 확인한다.
 */
const answerable = (userId: string) =>
  ({
    recipientId: userId,
    link: { status: "active" },
    status: { in: ["sent", "offered"] },
    expiresAt: { gt: new Date() },
  }) satisfies Prisma.PersonMatchWhereInput;

const upcoming = (times: Date[]) =>
  times.filter((time) => time.getTime() > Date.now()).sort((a, b) => a.getTime() - b.getTime());

const rangeOf = (days: ReturnType<typeof requestedDays>): Range => ({
  from: new Date(days[0]![0]),
  to: new Date(days.at(-1)![1]),
});

/** 누른 사람 자신의 달력. 읽을 수 없는 까닭은 본인의 것일 때만 이렇게 알린다. */
async function readOwnBusy(
  prisma: PrismaClient,
  side: Side,
  range: Range,
  calendarForEveryone: boolean,
) {
  const own = await readCalendarBusy(prisma, side, range, calendarForEveryone);
  if ("busy" in own) return own.busy;
  switch (own.unreadable) {
    case "calendar_off":
      throw refusal("FORBIDDEN", "Turn on Calendar first", "MATCH_CALENDAR_OFF");
    case "shared_space":
      throw refusal("FORBIDDEN", "Only a Space you use alone works", "MATCH_SHARED_SPACE");
    case "space_paused":
      throw new SpacePausedError();
    case "too_many":
      throw refusal(
        "UNPROCESSABLE_CONTENT",
        "Your calendar has too many entries around those days",
        "MATCH_TOO_MANY_ENTRIES",
      );
    case "account_off":
      throw connectionNotFound();
  }
}

/** 이어진 사람마다 `userId`가 정한 이름과 시간. */
export const connectedPeople = (db: Pick<Tx, "personLinkSide">, userId: string) =>
  db.personLinkSide.findMany({
    where: { userId, link: { status: "active" } },
    orderBy: { linkId: "asc" },
  });

/**
 * 상대의 달력과 계정은 읽지 않는다. 답과 걸리는 시간이 상대에 따라 달라지지 않는다. `stopped`는 봇이 보낼 때만
 * 준다. 저장하기 바로 앞의 설정을 보고, 보내지 않을 까닭이 있으면 그 `code`를 돌려준다.
 */
export async function requestPersonMatch(
  prisma: PrismaClient,
  userId: string,
  { id, fromDay, days: count, minutes }: MatchRequest,
  calendarForEveryone: boolean,
  stopped?: (people: Awaited<ReturnType<typeof connectedPeople>>) => string | undefined,
): Promise<void> {
  const side = await prisma.personLinkSide.findFirst({
    where: { linkId: id, userId, link: { status: "active" } },
  });
  if (!side) throw connectionNotFound();
  const now = Date.now();
  if (!canAskForDays({ fromDay, days: count }, side.timeZone, new Date(now)))
    throw new ClientError("BAD_REQUEST", "Pick days from today through the next 30 days");
  const range = rangeOf(requestedDays(fromDay, count, side.timeZone));
  await readOwnBusy(prisma, side, range, calendarForEveryone);

  await changePeople(prisma, "ask a connected person for a shared time", async (tx) => {
    const link = await lockLink(tx, id, userId);
    if (link.status !== "active") throw connectionNotFound();
    const recipientId = link.userAId === userId ? link.userBId : link.userAId;
    // 서로 다른 사람에게 동시에 보내도 계정 전체의 상한을 넘지 않게 한 줄로 세운다.
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`person-match:${userId}`}, 0))::text AS "lock"`;
    // 설정을 바꾸는 쪽도 연결부터 잠그므로, 여기서 본 이 사람의 이름과 시간은 저장할 때까지 그대로다.
    const why = stopped?.(await connectedPeople(tx, userId));
    if (why) throw new ClientError("CONFLICT", "This changed after it was approved", why);
    const open = await tx.personMatch.findMany({
      where: {
        linkId: id,
        OR: [
          // 거절된 것도 보낸 사람에게는 아직 열려 있다. 다시 보낼 수 있으면 거절이 드러난다.
          {
            requesterId: userId,
            status: { in: ["sent", "offered", "declined"] },
            expiresAt: { gt: new Date(now) },
          },
          answerable(userId),
        ],
      },
      select: { requesterId: true },
    });
    if (open.some((match) => match.requesterId === userId))
      throw refusal("CONFLICT", "You already asked this person", "MATCH_ALREADY_SENT");
    if (open.length)
      throw refusal("CONFLICT", "Answer this person's request first", "MATCH_ALREADY_RECEIVED");
    // 연결 번호가 아니라 사람으로 센다. 끊었다 다시 이어도 초기화되지 않는다.
    const recent = await tx.personMatch.findMany({
      where: { requesterId: userId, sentAt: { gt: new Date(now - DAY_MS) } },
      select: { recipientId: true },
    });
    const toThem = recent.filter((match) => match.recipientId === recipientId);
    if (recent.length >= MAX_DAILY || toThem.length >= MAX_DAILY_TO_ONE_PERSON)
      throw refusal("TOO_MANY_REQUESTS", "Try again tomorrow", "MATCH_DAILY_LIMIT");
    await tx.personMatch.create({
      data: {
        linkId: id,
        requesterId: userId,
        recipientId,
        fromDay,
        days: count,
        minutes,
        sentAt: new Date(now),
        expiresAt: new Date(Math.min(now + OPEN_FOR_MS, range.to.getTime())),
      },
    });
  });
}

/** 연결 행을 잠근다. 끊기, 취소, 고르기가 겹치면 먼저 잡은 쪽이 이긴다. 그 뒤에 요청을 다시 읽는다. */
async function lockMatch(tx: Tx, userId: string, id: string): Promise<void> {
  const match = await tx.personMatch.findUnique({ where: { id }, select: { linkId: true } });
  if (!match?.linkId) throw connectionNotFound();
  await lockLink(tx, match.linkId, userId);
}

async function lockAnswerable(tx: Tx, userId: string, id: string) {
  await lockMatch(tx, userId, id);
  const match = await tx.personMatch.findFirst({ where: { ...answerable(userId), id } });
  if (!match) throw connectionNotFound();
  return match;
}

type MatchTimes = { round: number; times: string[] };

/**
 * 받은 사람에게 후보를 보인다. 뽑은 것은 하나도 없던 것까지 저장하고 다시 뽑지 않는다. 다시 뽑을 수 있으면
 * 자기 달력을 바꿔 가며 상대의 바쁜 시간을 끝없이 알아낸다.
 */
export async function personMatchTimes(
  ...asked: Parameters<typeof drawMatchTimes>
): Promise<MatchTimes> {
  const shown = (await drawMatchTimes(...asked)) ?? (await drawMatchTimes(...asked));
  if (!shown) throw new ClientError("CONFLICT", "The hours to show just changed. Try again");
  return shown;
}

/** 뽑는 사이 누가 보이는 요일, 시간, 공간을 바꿨으면 null. 옛 설정으로 뽑은 것은 저장하지 않는다. */
async function drawMatchTimes(
  prisma: PrismaClient,
  userId: string,
  { id, round }: { id: string; round: number },
  calendarForEveryone: boolean,
): Promise<MatchTimes | null> {
  const answer = (match: { round: number; slots: Date[] }) => ({
    round: match.round,
    times: upcoming(match.slots).map((time) => time.toISOString()),
  });
  const match = await prisma.personMatch.findFirst({ where: { ...answerable(userId), id } });
  if (!match) throw connectionNotFound();
  if (match.status !== "sent" || match.round >= round) return answer(match);

  const bothSides = { where: { linkId: match.linkId! }, orderBy: { userId: "asc" } } as const;
  const readSides = () =>
    runAsSystem("read both people's hours for a shared time", () =>
      prisma.personLinkSide.findMany(bothSides),
    );
  const sides = await readSides();
  const mine = sides.find((side) => side.userId === userId);
  const theirs = sides.find((side) => side.userId === match.requesterId);
  if (!mine || !theirs) throw connectionNotFound();
  const { minutes } = match;
  const days = requestedDays(match.fromDay, match.days, theirs.timeZone);
  const range = rangeOf(days);
  // 잠그기 전에 읽는다. 잠근 채로 읽으면 보낸 사람이 기다리는 시간으로 상대가 보고 있는 것을 안다.
  const myBusy = await readOwnBusy(prisma, mine, range, calendarForEveryone);
  // 그사이 끊기거나 취소되거나 공간을 바꿨으면 상대의 달력은 읽지 않는다.
  if (!(await prisma.personMatch.count({ where: { ...answerable(userId), id } })))
    throw connectionNotFound();
  if (!isDeepStrictEqual(await readSides(), sides)) return null;
  const other = await readCalendarBusy(prisma, theirs, range, calendarForEveryone);
  // 상대의 달력을 읽을 수 없는 것은 함께 비는 시간이 없는 것과 같게 보인다.
  const starts =
    "busy" in other
      ? sharedStarts({
          days,
          minutes,
          now: new Date(),
          people: [
            { hours: theirs, busy: other.busy },
            { hours: mine, busy: myBusy },
          ],
        })
      : [];
  const slots = pickSlots(starts, { minutes, shown: match.slots, random: randomInt });

  return changePeople(prisma, "show a person the times both are free", async (tx) => {
    const latest = await lockAnswerable(tx, userId, id);
    // 그사이 다른 창에서 먼저 뽑았으면 그것을 보인다.
    if (latest.status !== "sent" || latest.round !== match.round) return answer(latest);
    if (!isDeepStrictEqual(await tx.personLinkSide.findMany(bothSides), sides)) return null;
    const data = { round: latest.round + 1, slots: [...latest.slots, ...slots] };
    return answer(await tx.personMatch.update({ where: { id }, data }));
  });
}

/** 받은 사람이 고른다. 이때부터 고른 시각만 보낸 사람에게 보인다. */
export async function offerPersonMatch(
  prisma: PrismaClient,
  userId: string,
  id: string,
  times: string[],
): Promise<void> {
  await changePeople(prisma, "offer times to the person who asked", async (tx) => {
    const { slots } = await lockAnswerable(tx, userId, id);
    const wanted = new Set(times.map((time) => Date.parse(time)));
    const offered = upcoming(slots).filter((slot) => wanted.has(slot.getTime()));
    if (offered.length !== wanted.size)
      throw new ClientError("BAD_REQUEST", "Pick from the suggested times");
    await tx.personMatch.update({ where: { id }, data: { status: "offered", offered } });
  });
}

/** 누구의 어떤 사정인지 가르지 않는다. 갈라지면 보낸 사람이 상대의 사정을 안다. */
const timeGone = () => refusal("CONFLICT", "That time no longer works", "MATCH_TIME_GONE");

/** 이제 잡아야 하면 true, 같은 시각으로 이미 잡았으면 false. 답이 없는 것과 거절도 같은 오류다. */
function needsBooking(
  { status, offered, expiresAt }: { status: string; offered: Date[]; expiresAt: Date },
  startsAt: Date,
): boolean {
  if (offered.some((time) => time.getTime() === startsAt.getTime())) {
    if (status === "booked") return false;
    if (status === "offered" && upcoming([startsAt]).length && upcoming([expiresAt]).length)
      return true;
  }
  throw timeGone();
}

/**
 * 보낸 사람이 고른 시각 하나를 눌러 두 사람의 달력에 한 건씩 넣는다. 받은 사람이 그 시각을 고른 것이 자기
 * 달력에 넣어도 된다는 동의다. 두 일정과 요청의 상태는 한 트랜잭션이라 한쪽만 생기지 않는다.
 */
export async function confirmPersonMatch(
  prisma: PrismaClient,
  userId: string,
  { id, time }: { id: string; time: string },
  calendarForEveryone: boolean,
  events: Pick<ThreadEvents, "publishSpaceChange"> | undefined,
): Promise<void> {
  const startsAt = new Date(time);
  const own = {
    where: { id, requesterId: userId, link: { status: "active" }, status: { not: "cancelled" } },
    include: { link: { include: { sides: { orderBy: { userId: "asc" } } } } },
  } satisfies Prisma.PersonMatchFindFirstArgs;
  const look = () =>
    runAsSystem("read a person's own request to confirm it", () =>
      prisma.personMatch.findFirst(own),
    );
  const seen = await look();
  const mine = seen?.link?.sides.find((side) => side.userId === userId);
  const theirs = seen?.link?.sides.find((side) => side.userId === seen.recipientId);
  if (!seen || !mine || !theirs) throw connectionNotFound();
  if (!needsBooking(seen, startsAt)) return;

  const { minutes } = seen;
  const range = { from: startsAt, to: new Date(startsAt.getTime() + minutes * 60_000) };
  const days = [[range.from.getTime(), range.to.getTime()]] as const;
  const free = (hours: typeof mine, busy: CalendarBusy[]) =>
    sharedStarts({ days, minutes, now: new Date(), people: [{ hours, busy }] })[0]!.length > 0;
  const canMeet = async (db: PrismaClient | Tx, side: typeof mine) => {
    const read = await readCalendarBusy(db, side, range, calendarForEveryone);
    return "busy" in read && free(side, read.busy);
  };
  // 잠그기 전에 읽는다. 내 달력이 안 되거나 그사이 연결, 요청, 설정이 바뀌거나 기한이 지났으면 상대의
  // 달력은 읽지 않는다.
  const works =
    free(mine, await readOwnBusy(prisma, mine, range, calendarForEveryone)) &&
    isDeepStrictEqual(await look(), seen) &&
    needsBooking(seen, startsAt) &&
    (await canMeet(prisma, theirs));
  /** 공간마다 일정을 넣을 달력. 두 달력이 모두 비었을 때만 채우고, 없으면 아래에서 잡지 않는다. */
  const calendars = new Map<string, string>();
  for (const { userId, spaceId } of works ? [mine, theirs] : []) {
    const owner = { userId, spaceId };
    const calendar = await runAsTenant(owner, () => ensureCalendarCollection(prisma, owner, null));
    await loadSpaceContentKeys(prisma, spaceId);
    calendars.set(spaceId, calendar.id);
  }

  const booked = await changePeople(prisma, "book a shared time in both calendars", async (tx) => {
    // 두 사람 가운데 한 명이라도 겹치는 확정은 한 줄로 선다. 넣을 수 있을 때만 선다. 안 되는 시각을 눌러도
    // 서면, 기다린 시간으로 상대가 다른 사람과 약속을 잡는 때를 안다.
    for (const person of works ? [userId, theirs.userId].sort() : [])
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`person-booking:${person}`}, 0))::text AS "lock"`;
    // 공간을 멈추거나 지우는 일은 여기부터 기다린다. 이미 멈췄는지는 아래에서 달력을 다시 읽을 때 본다.
    for (const spaceId of [...calendars.keys()].sort()) await spaceTakesWork(tx, spaceId);
    // 일정을 넣으면 사용자 행도 잠긴다. 계정 지우기는 사용자, 연결 차례로 잠그므로 같은 차례로 먼저 잠근다.
    await tx.$queryRaw`
      SELECT 1 FROM "user" WHERE id IN (${userId}, ${theirs.userId}) ORDER BY id FOR KEY SHARE`;
    await lockMatch(tx, userId, id);
    const match = await tx.personMatch.findFirst(own);
    if (!match) throw connectionNotFound();
    // 겹쳐 누른 앞의 것이 방금 잡았으면, 그 일정 때문에 바쁘게 읽었어도 성공이다.
    if (!needsBooking(match, startsAt)) return [];
    const sides = match.link!.sides;
    for (const side of sides) {
      const { userId, spaceId, label } = side;
      const collectionId = calendars.get(spaceId);
      // 잠그는 사이에 생긴 약속, 바꾼 요일과 시간, 멈춘 공간, 꺼진 계정이 모두 여기서 걸린다.
      if (!collectionId || !(await canMeet(tx, side))) throw timeGone();
      // 제목은 이 달력의 주인이 상대에게 붙인 이름이다. 상대가 쓴 글이나 상대의 번호는 넣지 않는다.
      const values = { title: label, status: "planned" };
      const when = { startsAt, endsAt: range.to };
      await tx.collectionRecord.create({
        data: { spaceId, collectionId, values, ...when, createdByUserId: userId },
      });
    }
    await tx.personMatch.update({
      where: { id },
      data: { status: "booked", slots: [], offered: [startsAt], expiresAt: range.to },
    });
    return sides;
  });
  for (const { spaceId } of booked) await events?.publishSpaceChange?.(spaceId, "collections");
}

/** 보낸 사람은 취소하고, 받은 사람은 거절하거나 고른 것을 거둔다. 잡은 것은 끝낼 수 없다. */
export async function endPersonMatch(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<void> {
  await changePeople(prisma, "end a request for a shared time", async (tx) => {
    await lockMatch(tx, userId, id);
    const match = await tx.personMatch.findFirst({
      where: {
        id,
        OR: [
          { requesterId: userId, status: { notIn: ["cancelled", "booked"] } },
          answerable(userId),
        ],
      },
    });
    if (!match) throw connectionNotFound();
    const status =
      match.requesterId === userId
        ? "cancelled"
        : match.status === "offered"
          ? "withdrawn"
          : "declined";
    await tx.personMatch.update({ where: { id }, data: { status, slots: [], offered: [] } });
  });
}

export async function listPersonMatches(
  prisma: PrismaClient,
  userId: string,
): Promise<PersonMatch[]> {
  // 후보와 뽑은 횟수는 고르지 않는다.
  const query = {
    select: {
      id: true,
      linkId: true,
      requesterId: true,
      fromDay: true,
      days: true,
      minutes: true,
      status: true,
      offered: true,
      expiresAt: true,
    },
    orderBy: { sentAt: "desc" },
  } as const;
  const linkId = { not: null };
  /** 잡은 약속은 보낸 지 7일이 지나도 끝날 때까지 두 사람에게 보인다. */
  const booked = { status: "booked", expiresAt: { gt: new Date() } };
  const received = await prisma.personMatch.findMany({
    where: { OR: [answerable(userId), { recipientId: userId, linkId, ...booked }] },
    ...query,
  });
  const sent = await runAsSystem("read what became of a person's own requests", () =>
    prisma.personMatch.findMany({
      where: {
        requesterId: userId,
        linkId,
        OR: [
          booked,
          {
            status: { notIn: ["cancelled", "booked"] },
            sentAt: { gt: new Date(Date.now() - KEPT_FOR_MS) },
          },
        ],
      },
      ...query,
    }),
  );
  return [...received, ...sent].map((match): PersonMatch => {
    const { id, fromDay, days, minutes, status, expiresAt } = match;
    const open = expiresAt.getTime() > Date.now();
    const booked = status === "booked";
    const chosen = open && status === "offered" ? upcoming(match.offered) : [];
    const times = booked ? match.offered : chosen;
    // 거절한 것은 만료될 때까지 답이 없는 것과 같다. 고른 시각이 모두 지난 것은 다시 고를 수 있다.
    const waiting = open && ["sent", "offered", "declined"].includes(status);
    return {
      id,
      connectionId: match.linkId!,
      mine: match.requesterId === userId,
      fromDay,
      days,
      minutes,
      expiresAt: expiresAt.toISOString(),
      state: booked ? "booked" : times.length ? "offered" : waiting ? "waiting" : "closed",
      times: times.map((time) => time.toISOString()),
    };
  });
}

/**
 * 만료된 요청의 시각을 비운다. 행은 하루 상한을 세려고 남기고, 보낸 지 7일이 지나면 지운다. 잡은 약속은
 * 끝날 때 만료되고, 그때부터 아무 목록에도 없으므로 언제였는지까지 비운다.
 */
export function prunePersonMatches(prisma: PrismaClient, now: Date): Promise<number> {
  return runAsSystem("prune requests for a shared time", async () => {
    const expired = { expiresAt: { lte: now } };
    await prisma.personMatch.updateMany({
      where: { ...expired, status: "booked", offered: { isEmpty: false } },
      data: FORGOTTEN_MATCH,
    });
    await prisma.personMatch.updateMany({
      where: { ...expired, OR: [{ slots: { isEmpty: false } }, { offered: { isEmpty: false } }] },
      data: { slots: [], offered: [] },
    });
    const { count } = await prisma.personMatch.deleteMany({
      where: { ...expired, sentAt: { lt: new Date(now.getTime() - KEPT_FOR_MS) } },
    });
    return count;
  });
}
