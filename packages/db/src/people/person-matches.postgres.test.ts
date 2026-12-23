import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { setSpacePaused } from "../spaces/space-pause.js";
import { endPersonLink } from "./person-links.js";
import {
  confirmPersonMatch,
  endPersonMatch,
  listPersonMatches,
  offerPersonMatch,
  personMatchTimes,
  prunePersonMatches,
  requestPersonMatch,
} from "./person-matches.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

describe.skipIf(!enabled)("who may have a calendar read (PostgreSQL)", () => {
  type Person = Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  const HOUR = 60 * 60 * 1000;
  const fromDay = new Date(Date.now() + 48 * HOUR).toISOString().slice(0, 10);
  const asked = { fromDay, days: 3, minutes: 60 as const };
  /** 하루 상한에 쓰지 않는 것을 모두 비운 요청. */
  const forgotten = {
    ...{ fromDay: "", days: 0, minutes: 0 },
    ...{ slots: [], offered: [], expiresAt: new Date(0) },
  };
  const notFound = { kind: "NOT_FOUND", message: "This connection was not found" };
  let prisma: PrismaClient;
  /** 일정을 읽은 공간. 모두 켜진 계정이라, 비어 있으면 달력을 읽는 함수를 한 번도 부르지 않은 것이다. */
  let calendars: unknown[];
  /** 달력을 읽은 바로 뒤, 답을 돌려주기 앞에 할 일. 인자는 몇 번째 달력인지다. */
  let afterCalendar: (nth: number) => Promise<unknown>;
  /** 일정을 넣기 바로 앞에서 할 일. 인자는 그 일정의 공간이다. */
  let beforeEntry: (spaceId: string) => unknown;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let [ann, bea, cee]: Person[] = [];
  let linkId: string;
  let id: string;

  const send = (who: Person) =>
    runAsTenant(who, () => requestPersonMatch(prisma, who.userId, { id: linkId, ...asked }, true));
  const open = (who: Person, round = 1) =>
    runAsTenant(who, () => personMatchTimes(prisma, who.userId, { id, round }, true));
  const offer = (times: string[]) =>
    runAsTenant(bea!, () => offerPersonMatch(prisma, bea!.userId, id, times));
  const end = (who: Person, block: boolean) => endPersonLink(prisma, who.userId, linkId, block);
  const setLink = (status: string) =>
    system.personLink.update({ where: { id: linkId }, data: { status } });
  const setMatch = (data: Parameters<PrismaClient["personMatch"]["update"]>[0]["data"]) =>
    system.personMatch.update({ where: { id }, data });
  const setSide = (who: Person, data: object) =>
    system.personLinkSide.updateMany({ where: { userId: who.userId }, data });
  /** 두 사람을 잇고 `asker`가 부탁한 상태로 만든다. */
  const connect = async (asker: Person, other: Person) => {
    const hours = { days: [0, 1, 2, 3, 4, 5, 6], startMinute: 540, endMinute: 1260 };
    const side = ({ userId, spaceId }: Person) => {
      return { userId, spaceId, label: "Friend", timeZone: "UTC", ...hours };
    };
    const [userAId, userBId] = [asker.userId, other.userId].sort() as [string, string];
    const link = await system.personLink.create({
      data: {
        ...{ userAId, userBId, inviterId: asker.userId, status: "active" },
        sides: { create: [side(asker), side(other)] },
      },
    });
    const sentAt = new Date();
    return system.personMatch.create({
      data: {
        ...{ linkId: link.id, requesterId: asker.userId, recipientId: other.userId },
        ...{ ...asked, sentAt, expiresAt: new Date(sentAt.getTime() + HOUR) },
      },
    });
  };
  const locksWaitedFor = () => system.$queryRaw<[]>`
    SELECT 1 FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  /** 잠금을 기다리기 시작하면 true, 기다리지 않고 끝나면 false. */
  const waits = async (work: Promise<unknown>) => {
    let ended = false;
    const end = () => {
      ended = true;
    };
    work.then(end, end);
    await expect.poll(async () => ended || (await locksWaitedFor()).length > 0).toBe(true);
    return !ended;
  };

  beforeAll(() => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma.$extends({
      query: {
        collectionRecord: {
          async findMany({ args, query }) {
            const nth = calendars.push(args.where?.spaceId);
            const records = await query(args);
            await afterCalendar(nth);
            return records;
          },
          async create({ args, query }) {
            await beforeEntry(args.data.spaceId!);
            return query(args);
          },
        },
      },
    }) as unknown as PrismaClient;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });
  beforeEach(async () => {
    const person = () =>
      runAsSystem("test fixture", () =>
        provisionMessagingIdentity(prisma, { provider: "test", address: `match-${randomUUID()}` }),
      );
    [ann, bea, cee] = [await person(), await person(), await person()];
    const match = await connect(ann!, bea!);
    [id, linkId] = [match.id, match.linkId!];
    [calendars, afterCalendar, beforeEntry] = [[], async () => undefined, () => undefined];
  });
  afterEach(async () => {
    const people = [ann!, bea!, cee!];
    const [users, spaces] = [people.map((who) => who.userId), people.map((who) => who.spaceId)];
    await system.messagingIdentity.deleteMany({ where: { userId: { in: users } } });
    await system.organization.deleteMany({ where: { id: { in: spaces } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
  });
  afterAll(async () => {
    await close?.();
  });

  it("reads both calendars once for the person whose turn it is", async () => {
    expect((await open(bea!)).times).toHaveLength(3);
    expect(calendars).toEqual([bea!.spaceId, ann!.spaceId]);
  });

  it("goes by the days of the one who asked, and never repeats a time", async () => {
    await setMatch({ days: 1 });
    const seoul = { timeZone: "Asia/Seoul", startMinute: 0, endMinute: 120 };
    await system.personLinkSide.updateMany({ where: { userId: bea!.userId }, data: seoul });
    await system.personLinkSide.updateMany({
      where: { userId: ann!.userId },
      data: { startMinute: 0, endMinute: 1440 },
    });
    const { times } = await open(bea!);
    // 서울의 0시부터 2시는 부탁한 사람에게 그날 15시부터 17시다.
    expect(times[0]).toMatch(new RegExp(`^${fromDay}T1[56]:`));
    expect(await open(bea!, 2)).toEqual({ round: 2, times });
  });

  it.each<[string, () => Promise<unknown>, (() => Person)?]>([
    ["the connection waits to be confirmed", () => setLink("pending")],
    ["the connection ended", () => end(ann!, false)],
    ["the one who asked blocked", () => end(ann!, true)],
    ["the one asked blocked", () => end(bea!, true)],
    ["a stranger opens it", async () => undefined, () => cee!],
    ["the one who asked opens it", async () => undefined, () => ann!],
    ["the one asked is an outsider", () => setMatch({ recipientId: cee!.userId }), () => cee!],
    ["the one who asked is an outsider", () => setMatch({ requesterId: cee!.userId })],
    ["it expired", () => setMatch({ expiresAt: new Date() })],
    ["it was turned down", () => setMatch({ status: "declined" })],
    ["it was cancelled", () => setMatch({ status: "cancelled" })],
  ])("reads no calendar when %s", async (_, change, who = () => bea!) => {
    await change();
    await expect(open(who())).rejects.toMatchObject(notFound);
    expect(calendars).toEqual([]);
  });

  it("reads no calendar again for a round already drawn or a request already answered", async () => {
    const slots = [50, 49, -1].map((hours) => new Date(Date.now() + hours * HOUR));
    // 지난 것은 빼고 시각 순서로 준다.
    const times = [slots[1]!.toISOString(), slots[0]!.toISOString()];
    await setMatch({ round: 1, slots });
    expect(await open(bea!, 1)).toEqual({ round: 1, times });
    await expect(offer([slots[2]!.toISOString()])).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    await setMatch({ status: "offered", offered: slots });
    expect(await open(bea!, 2)).toEqual({ round: 1, times });
    expect(calendars).toEqual([]);
  });

  it("reads no calendar to send without a confirmed connection of one's own", async () => {
    await expect(send(cee!)).rejects.toMatchObject(notFound);
    await setLink("pending");
    await expect(send(ann!)).rejects.toMatchObject(notFound);
    await setLink("active");
    await end(bea!, true);
    await expect(send(ann!)).rejects.toMatchObject(notFound);
    expect(calendars).toEqual([]);
  });

  describe.each([1, 2])("while calendar %i is being read", (nth) => {
    it.each<[string, () => Promise<unknown>]>([
      ["the one who asked blocks", () => end(ann!, true)],
      ["the one asked blocks", () => end(bea!, true)],
      ["the connection ends", () => end(ann!, false)],
      ["the connection stops being confirmed", () => setLink("pending")],
      ["the request is cancelled", () => endPersonMatch(prisma, ann!.userId, id)],
      ["the request expires", () => setMatch({ expiresAt: new Date() })],
    ])("keeps and gives nothing when %s", async (_, change) => {
      afterCalendar = async (read) => read === nth && change();
      await expect(open(bea!)).rejects.toMatchObject(notFound);
      const kept = await system.personMatch.findUnique({ where: { id } });
      expect(kept).toMatchObject({ round: 0, slots: [], offered: [] });
      expect(calendars).toEqual([bea!.spaceId, ann!.spaceId].slice(0, nth));
    });

    it("draws again when either of them changes the hours they show", async () => {
      for (const [round, who] of [ann!, bea!].entries()) {
        const where = { linkId_userId: { linkId, userId: who.userId } };
        // 한 시간만 남긴다. 옛 설정으로 뽑았으면 다른 시각도 나온다.
        const data = { startMinute: 1140, endMinute: 1200 };
        calendars = [];
        afterCalendar = async (read) =>
          read === nth && system.personLinkSide.update({ where, data });
        const { times } = await open(bea!, round + 1);
        expect(times.every((time) => time.slice(11, 13) === "19")).toBe(true);
        // 바뀐 것을 알고도 옛 공간의 달력을 읽지 않는다.
        expect(calendars).toHaveLength(nth + 2);
        await system.personLinkSide.update({
          where,
          data: { startMinute: 540, endMinute: 1260 },
        });
        await setMatch({ slots: [] });
      }
    });
  });

  it("gives up when the hours keep changing", async () => {
    let endMinute = 1260;
    afterCalendar = () =>
      system.personLinkSide.updateMany({ where: { linkId }, data: { endMinute: --endMinute } });
    await expect(open(bea!)).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(calendars).toEqual([bea!.spaceId, bea!.spaceId]);
    expect(await system.personMatch.findUnique({ where: { id } })).toMatchObject({ round: 0 });
  });

  it("asks again once every time offered has passed", async () => {
    const state = async (who: Person) =>
      (await runAsTenant(who, () => listPersonMatches(prisma, who.userId)))[0];
    await setMatch({ status: "offered", offered: [new Date(Date.now() - 1)] });
    expect(await state(ann!)).toMatchObject({ mine: true, state: "waiting", times: [] });
    expect(await state(bea!)).toMatchObject({ mine: false, state: "waiting", times: [] });
    expect(await open(bea!)).toMatchObject({ times: [] });
  });

  it("draws no second time once one is offered from another window", async () => {
    const [time] = (await open(bea!)).times;
    const before = await system.personMatch.findUniqueOrThrow({ where: { id } });
    calendars = [];
    afterCalendar = async (nth) => nth === 2 && offer([time!]);
    expect(await open(bea!, 2)).toMatchObject({ round: 1, times: { length: 3 } });
    const kept = await system.personMatch.findUnique({ where: { id } });
    expect(kept).toEqual({ ...before, status: "offered", offered: [new Date(time!)] });
  });

  it("sends nothing when the connection changes while one's own calendar is read", async () => {
    await system.personMatch.deleteMany({ where: { id } });
    for (const change of [() => setLink("pending"), () => end(bea!, true)]) {
      afterCalendar = change;
      await expect(send(ann!)).rejects.toMatchObject(notFound);
      expect(await system.personMatch.count({ where: { requesterId: ann!.userId } })).toBe(0);
      if (await system.personLink.count({ where: { id: linkId } })) await setLink("active");
    }
  });

  describe("putting a chosen time in both calendars", () => {
    const at = (time: string) => new Date(`${fromDay}T${time}:00.000Z`);
    const [ten, noon] = [at("10:00"), at("12:00")];
    const gone = { kind: "CONFLICT", code: "MATCH_TIME_GONE" };
    let changed: string[];
    const events = {
      publishSpaceChange: async (spaceId: string, kind: string) => {
        changed.push(`${spaceId} ${kind}`);
      },
    };
    const book = (who = ann!, time = ten, match = id) =>
      runAsTenant(who, () => {
        const chosen = { id: match, time: time.toISOString() };
        return confirmPersonMatch(prisma, who.userId, chosen, true, events);
      });
    /** 다른 시험 파일의 자료는 세지도 지우지도 않는다. */
    const here = () => ({ spaceId: { in: [ann!.spaceId, bea!.spaceId, cee!.spaceId] } });
    const entries = () => system.collectionRecord.count({ where: here() });
    const place = async ({ userId, spaceId }: Person, startsAt: Date, endsAt: Date) => {
      const data = { spaceId, name: "Calendar", kind: "calendar", createdByUserId: userId };
      const { id: collectionId } = await system.collection.create({
        data: { ...data, fields: [], views: [] },
      });
      await system.collectionRecord.create({
        data: { spaceId, collectionId, values: {}, startsAt, endsAt },
      });
    };
    const join = async ({ spaceId }: Person, { userId }: Person) => {
      const member = { userId, organizationId: spaceId, createdAt: new Date() };
      await system.member.create({ data: { ...member, id: randomUUID(), role: "member" } });
      await system.spaceMember.createMany({
        data: { ...member, id: randomUUID(), spaceId },
        skipDuplicates: true,
      });
    };
    const bookingKey = ({ userId }: Person) => `person-booking:${userId}`;
    /** 이 사람이 다른 누구와 약속을 잡는 동안 할 일. */
    const whileBooking = <T>(keys: string[], work: (tx: Prisma.TransactionClient) => Promise<T>) =>
      system.$transaction(async (tx) => {
        for (const key of keys)
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
        return work(tx);
      });
    const turnOff = (who: Person) =>
      system.user.update({ where: { id: who.userId }, data: { deactivatedAt: new Date() } });

    const chosen = { status: "offered", round: 1, slots: [ten, noon], offered: [ten, noon] };

    beforeEach(async () => {
      changed = [];
      await setMatch(chosen);
    });

    it("adds one entry to each, once, and tells both Spaces", async () => {
      await system.personLinkSide.updateMany({
        where: { userId: bea!.userId },
        data: { label: "The one who asked" },
      });
      await book();
      // 잠그기 전에 한 번, 잠근 뒤에 한 번 읽는다.
      expect(calendars.slice(0, 2)).toEqual([ann!.spaceId, bea!.spaceId]);
      expect(calendars.slice(2).sort()).toEqual([ann!.spaceId, bea!.spaceId].sort());
      const both = [ann!, bea!].map(({ spaceId }) => `${spaceId} collections`);
      expect(changed.sort()).toEqual(both.sort());
      const added = await system.collectionRecord.findMany({
        where: here(),
        include: { collection: true },
      });
      const found = added.map(({ spaceId, values, startsAt, endsAt, allDay, ...entry }) => ({
        ...{ spaceId, values, startsAt, endsAt, allDay, by: entry.createdByUserId },
        in: [entry.collection.spaceId, entry.collection.kind, entry.collection.memberUserId],
      }));
      const entry = ({ spaceId, userId }: Person, title: string) => ({
        ...{ spaceId, values: { title, status: "planned" }, allDay: false, by: userId },
        ...{ startsAt: ten, endsAt: at("11:00"), in: [spaceId, "calendar", null] },
      });
      expect(found).toHaveLength(2);
      expect(found).toEqual(
        expect.arrayContaining([entry(ann!, "Friend"), entry(bea!, "The one who asked")]),
      );
      const kept = await system.personMatch.findUnique({ where: { id } });
      const booked = { status: "booked", slots: [], offered: [ten], expiresAt: at("11:00") };
      expect(kept).toMatchObject(booked);

      [calendars, changed] = [[], []];
      await book();
      await expect(book(ann, noon)).rejects.toMatchObject(gone);
      for (const who of [ann!, bea!])
        await expect(endPersonMatch(prisma, who.userId, id)).rejects.toMatchObject(notFound);
      expect([calendars, changed]).toEqual([[], []]);
      expect(await system.personMatch.findUnique({ where: { id } })).toEqual(kept);
      expect(await entries()).toBe(2);
    });

    it.each<[string, () => Promise<unknown>, object, (() => Person)?]>([
      ["the connection waits to be confirmed", () => setLink("pending"), notFound],
      ["the connection ended", () => end(bea!, false), notFound],
      ["the one who asked blocked", () => end(ann!, true), notFound],
      ["the one who chose blocked", () => end(bea!, true), notFound],
      ["a stranger tries", async () => undefined, notFound, () => cee!],
      ["the one who chose tries", async () => undefined, notFound, () => bea!],
      ["the other is an outsider", () => setMatch({ recipientId: cee!.userId }), notFound],
      ["it was cancelled", () => setMatch({ status: "cancelled" }), notFound],
      ["nothing was chosen", () => setMatch({ status: "sent", offered: [] }), gone],
      ["it was only suggested", () => setMatch({ status: "sent" }), gone],
      ["it was turned down", () => setMatch({ status: "declined" }), gone],
      ["the choice was taken back", () => setMatch({ status: "withdrawn" }), gone],
      ["another time was chosen", () => setMatch({ offered: [noon] }), gone],
      ["it expired", () => setMatch({ expiresAt: new Date() }), gone],
    ])("reads no calendar when %s", async (_, change, answer, who = () => ann!) => {
      await change();
      await expect(book(who())).rejects.toMatchObject(answer);
      expect(calendars).toEqual([]);
      expect(await entries()).toBe(0);
    });

    it("books nothing that has already begun", async () => {
      const begun = new Date(Date.now() - 60_000);
      await setMatch({ offered: [begun] });
      await expect(book(ann, begun)).rejects.toMatchObject(gone);
      expect(calendars).toEqual([]);
    });

    describe.each([1, 2])("while calendar %i is being read", (nth) => {
      it.each<[string, () => Promise<unknown>, object]>([
        ["the one who asked blocks", () => end(ann!, true), notFound],
        ["the one who chose ends it", () => end(bea!, false), notFound],
        ["the connection stops being confirmed", () => setLink("pending"), notFound],
        ["it is cancelled", () => endPersonMatch(prisma, ann!.userId, id), notFound],
        ["the choice is taken back", () => endPersonMatch(prisma, bea!.userId, id), gone],
        ["another time is chosen", () => offer([noon.toISOString()]), gone],
        ["it expires", () => setMatch({ expiresAt: new Date() }), gone],
        ["the account of the one who asked is turned off", () => turnOff(ann!), gone],
        ["the account of the one who chose is turned off", () => turnOff(bea!), gone],
        ["someone joins the Space of the one who asked", () => join(ann!, cee!), gone],
        ["someone joins the Space of the one who chose", () => join(bea!, cee!), gone],
        [
          "the one who chose moves to another calendar",
          async () => {
            const { userId, spaceId } = cee!;
            await join(cee!, bea!);
            await system.spaceMember.deleteMany({ where: { userId, spaceId } });
            await setSide(bea!, { spaceId });
          },
          gone,
        ],
        [
          "the one who asked keeps only afternoons",
          () => setSide(ann!, { startMinute: 720 }),
          gone,
        ],
        ["the one who chose leaves out every day", () => setSide(bea!, { days: [] }), gone],
        [
          "it becomes night for the one who chose",
          () => setSide(bea!, { timeZone: "America/Los_Angeles" }),
          gone,
        ],
        [
          "the Space of the one who asked is paused",
          () => setSpacePaused(system, ann!.spaceId, true),
          gone,
        ],
        [
          "the Space of the one who chose is paused",
          () => setSpacePaused(system, bea!.spaceId, true),
          gone,
        ],
      ])("books nothing when %s", async (_, change, answer) => {
        afterCalendar = async (read) => read === nth && change();
        await expect(book()).rejects.toMatchObject(answer);
        // 끝난 부탁으로는 상대의 달력을 읽지 않는다.
        if (answer === notFound)
          expect(calendars).toEqual([ann!.spaceId, bea!.spaceId].slice(0, nth));
        expect(await entries()).toBe(0);
        expect(changed).toEqual([]);
      });

      it("adds no second pair when another window books the same time", async () => {
        afterCalendar = async (read) => read === nth && book();
        await book();
        expect(await entries()).toBe(2);
        expect(changed).toHaveLength(2);
      });
    });

    it("reads only one's own calendar when the answer runs out meanwhile", async () => {
      const expiresAt = new Date(Date.now() + 60_000);
      await setMatch({ expiresAt });
      afterCalendar = async () => vi.useFakeTimers({ now: expiresAt, toFake: ["Date"] });
      try {
        await expect(book()).rejects.toMatchObject(gone);
      } finally {
        vi.useRealTimers();
      }
      expect(calendars).toEqual([ann!.spaceId]);
    });

    it("reads the other calendar only when one's own is free, with one answer for both", async () => {
      await place(bea!, at("10:30"), at("10:40"));
      // 안 되는 시각을 눌러서는 상대가 다른 사람과 약속을 잡는 중인지 기다린 시간으로 알 수 없다.
      await whileBooking([ann!, bea!].map(bookingKey), () =>
        expect(book()).rejects.toMatchObject(gone),
      );
      expect(calendars).toEqual([ann!.spaceId, bea!.spaceId]);
      await place(ann!, at("09:30"), at("10:01"));
      calendars = [];
      await expect(book()).rejects.toMatchObject(gone);
      expect(calendars).toEqual([ann!.spaceId]);
      expect(await entries()).toBe(2);
      // 맞닿은 일정과는 겹치지 않는다. 쓰던 달력에 넣는다.
      await system.collection.deleteMany({ where: here() });
      await place(ann!, at("09:00"), ten);
      await place(bea!, at("11:00"), noon);
      await book();
      expect(await entries()).toBe(4);
      expect(await system.collection.count({ where: here() })).toBe(2);
    });

    it.each<[string, () => [Person, Person]]>([
      ["two people one person asked", () => [ann!, cee!]],
      ["one person two people asked", () => [cee!, bea!]],
    ])("books only the first of the same time with %s", async (_, pair) => {
      const [asker, other] = pair();
      const { id: match } = await connect(asker, other);
      await system.personMatch.update({ where: { id: match }, data: chosen });
      let later: Promise<void> | undefined;
      beforeEntry = async () => {
        beforeEntry = () => undefined;
        later = book(asker, ten, match);
        expect(await waits(later)).toBe(true);
      };
      await book();
      await expect(later).rejects.toMatchObject(gone);
      expect(await entries()).toBe(2);
      await book(asker, noon, match);
      expect(await entries()).toBe(4);
    });

    it("lines both people up in one order, whichever of them books", async () => {
      const people = { linkId, requesterId: bea!.userId, recipientId: ann!.userId };
      const sentAt = new Date();
      const back = await system.personMatch.create({
        data: { ...asked, ...people, ...chosen, sentAt, expiresAt: noon },
      });
      const keys = [ann!, bea!].map(bookingKey).sort();
      let both: Promise<unknown> | undefined;
      await whileBooking(keys, async (tx) => {
        both = Promise.all([book(), book(bea!, noon, back.id)]);
        const waitedFor = () => tx.$queryRaw`
          SELECT key, count(*)::int AS people FROM unnest(${keys}::text[]) AS key
          JOIN pg_locks ON locktype = 'advisory' AND NOT granted
            AND objid::bigint = hashtextextended(key, 0) & 4294967295
          GROUP BY key`;
        // 서로 다른 것부터 잡으면, 하나씩 쥐고 서로 기다린다.
        await expect.poll(waitedFor).toEqual([{ key: keys[0], people: 2 }]);
      });
      await both;
      expect(await entries()).toBe(4);
    });

    it("reads and makes no calendar in a paused Space", async () => {
      await setSpacePaused(system, bea!.spaceId, true);
      await expect(book()).rejects.toMatchObject(gone);
      expect(calendars).toEqual([ann!.spaceId]);
      // 자기 공간의 사정은 자기에게만 알린다.
      await setSpacePaused(system, ann!.spaceId, true);
      await expect(book()).rejects.toMatchObject({ kind: "FORBIDDEN", code: "SPACE_PAUSED" });
      expect(calendars).toEqual([ann!.spaceId]);
      expect(await system.collection.count({ where: here() })).toBe(0);
      for (const { spaceId } of [ann!, bea!]) await setSpacePaused(system, spaceId, false);
      await book();
      expect(await entries()).toBe(2);
    });

    it.each<[string, () => Person]>([
      ["the one who asked", () => ann!],
      ["the one who chose", () => bea!],
    ])("lets the Space of %s be paused only after both entries are in", async (_, who) => {
      let paused: Promise<boolean> | undefined;
      beforeEntry = async () => {
        beforeEntry = () => undefined;
        paused = setSpacePaused(system, who().spaceId, true);
        expect(await waits(paused)).toBe(true);
      };
      await book();
      expect(await paused).toBe(true);
      expect(await entries()).toBe(2);
      // 이미 잡은 것은 공간이 멈춘 뒤에 다시 눌러도 성공이다.
      await book();
    });

    it("keeps nothing of when it is once the connection ends, and both entries", async () => {
      const { sentAt } = await system.personMatch.findUniqueOrThrow({ where: { id } });
      await book();
      await end(bea!, true);
      const [requesterId, recipientId] = [ann!.userId, bea!.userId];
      expect(await system.personMatch.findUnique({ where: { id } })).toEqual({
        ...{ id, linkId: null, requesterId, recipientId, sentAt, status: "booked", round: 1 },
        ...forgotten,
      });
      expect(await entries()).toBe(2);
    });

    it("leaves neither entry when one cannot be added, and works when tried again", async () => {
      for (const { spaceId } of [ann!, bea!]) {
        beforeEntry = (into) => {
          if (into === spaceId) throw new Error("disk full");
        };
        await expect(book()).rejects.toThrow("disk full");
        expect(await entries()).toBe(0);
        const kept = await system.personMatch.findUnique({ where: { id } });
        expect(kept).toMatchObject({ status: "offered", offered: [ten, noon] });
      }
      expect(changed).toEqual([]);
      beforeEntry = () => undefined;
      await book();
      expect(await entries()).toBe(2);
    });

    it("holds no connection while it waits for an account being deleted", async () => {
      // 달력이 이미 있어야 연결을 잠그는 데까지 간다. 없으면 달력을 만들다가 먼저 기다린다.
      for (const who of [ann!, bea!]) await place(who, at("08:00"), at("09:00"));
      let answer: Promise<void> | undefined;
      await runAsSystem("hold an account like its deletion does", () =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "user" WHERE id = ${bea!.userId} FOR UPDATE`;
          answer = book();
          expect(await waits(answer)).toBe(true);
          // 연결을 쥐고 기다리면, 사용자 다음에 연결을 지우는 계정 지우기와 서로 기다린다.
          await tx.$queryRaw`SELECT 1 FROM person_links WHERE id = ${linkId} FOR UPDATE NOWAIT`;
        }),
      );
      await answer;
      expect(await entries()).toBe(4);
    });
  });

  it("forgets the times of expired requests, and the requests after a week", async () => {
    const now = new Date();
    const DAY = 24 * HOUR;
    const slots = [new Date(now.getTime() + 50 * HOUR)];
    const row = (sentDaysAgo: number, expiresIn: number, status: string) => ({
      ...{ ...asked, linkId, requesterId: ann!.userId, recipientId: bea!.userId, status },
      ...{ round: 1, slots, offered: slots, sentAt: new Date(now.getTime() - sentDaysAgo * DAY) },
      expiresAt: new Date(now.getTime() + expiresIn),
    });
    await system.personMatch.deleteMany({ where: { id } });
    const rows = [
      row(2, 0, "offered"),
      row(6.9, -HOUR, "sent"),
      row(7.1, -HOUR, "offered"),
      row(1, 1000, "offered"),
      row(20, HOUR, "booked"),
      row(20, 0, "booked"),
      row(3, 0, "booked"),
    ];
    await system.personMatch.createMany({ data: rows });
    // 같은 DB에 다른 시험이 남긴 오래된 요청도 함께 지운다.
    expect(await prunePersonMatches(prisma, now)).toBeGreaterThanOrEqual(2);
    const left = await system.personMatch.findMany({
      where: { requesterId: ann!.userId },
      orderBy: { sentAt: "asc" },
    });
    const [emptied, kept] = [
      { slots: [], offered: [] },
      { slots, offered: slots },
    ];
    // 잡지 않은 것의 만료된 때는 보낸 사람의 목록에 나온다. 바꾸면 상대가 후보를 봤는지가 드러난다.
    expect(left).toMatchObject([
      { status: "booked", ...asked, ...kept },
      { status: "sent", expiresAt: rows[1]!.expiresAt, ...asked, ...emptied },
      { status: "booked", sentAt: rows[6]!.sentAt, ...forgotten },
      { status: "offered", expiresAt: rows[0]!.expiresAt, ...asked, ...emptied },
      { status: "offered", expiresAt: rows[3]!.expiresAt, ...asked, ...kept },
    ]);
  });
});
