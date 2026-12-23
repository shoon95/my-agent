import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { endPersonLink } from "./person-links.js";
import {
  confirmPersonMatch,
  endPersonMatch,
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
  const notFound = { kind: "NOT_FOUND", message: "This connection was not found" };
  let prisma: PrismaClient;
  /** 일정을 읽은 공간. 모두 켜진 계정이라, 비어 있으면 달력을 읽는 함수를 한 번도 부르지 않은 것이다. */
  let calendars: unknown[];
  /** 달력을 읽은 바로 뒤, 답을 돌려주기 앞에 할 일. 인자는 몇 번째 달력인지다. */
  let afterCalendar: (nth: number) => Promise<unknown>;
  /** 일정을 넣기 바로 앞에서 할 일. 인자는 그 일정의 공간이다. */
  let beforeEntry: (spaceId: string) => void;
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
            beforeEntry(args.data.spaceId!);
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
    const hours = { days: [0, 1, 2, 3, 4, 5, 6], startMinute: 540, endMinute: 1260 };
    const side = ({ userId, spaceId }: Person) => {
      return { userId, spaceId, label: "Friend", timeZone: "UTC", ...hours };
    };
    const [userAId, userBId] = [ann!.userId, bea!.userId].sort() as [string, string];
    const link = await system.personLink.create({
      data: {
        ...{ userAId, userBId, inviterId: ann!.userId, status: "active" },
        sides: { create: [side(ann!), side(bea!)] },
      },
    });
    linkId = link.id;
    const sentAt = new Date();
    const match = await system.personMatch.create({
      data: {
        ...{ linkId, requesterId: ann!.userId, recipientId: bea!.userId, ...asked, sentAt },
        expiresAt: new Date(sentAt.getTime() + HOUR),
      },
    });
    id = match.id;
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
    });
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
    const book = (who = ann!, time = ten) =>
      runAsTenant(who, () =>
        confirmPersonMatch(prisma, who.userId, { id, time: time.toISOString() }, true, events),
      );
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
    const turnOff = (who: Person) =>
      system.user.update({ where: { id: who.userId }, data: { deactivatedAt: new Date() } });

    beforeEach(async () => {
      changed = [];
      await setMatch({ status: "offered", round: 1, slots: [ten, noon], offered: [ten, noon] });
    });

    it("adds one entry to each, once, and tells both Spaces", async () => {
      await system.personLinkSide.updateMany({
        where: { userId: bea!.userId },
        data: { label: "The one who asked" },
      });
      await book();
      expect(calendars).toEqual([ann!.spaceId, bea!.spaceId]);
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
          () =>
            system.personLinkSide.updateMany({
              where: { userId: bea!.userId },
              data: { spaceId: cee!.spaceId },
            }),
          gone,
        ],
      ])("books nothing when %s", async (_, change, answer) => {
        afterCalendar = async (read) => read === nth && change();
        await expect(book()).rejects.toMatchObject(answer);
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

    it("reads the other calendar only when one's own is free, with one answer for both", async () => {
      await place(bea!, at("10:30"), at("10:40"));
      await expect(book()).rejects.toMatchObject(gone);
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
          const waiting = () => system.$queryRaw<[]>`
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          await expect.poll(async () => (await waiting()).length).toBeGreaterThan(0);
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
    expect(left).toMatchObject([
      { status: "booked", ...kept },
      { status: "sent", ...emptied },
      { status: "offered", ...emptied },
      { status: "offered", expiresAt: rows[3]!.expiresAt, ...kept },
    ]);
  });
});
