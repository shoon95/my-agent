import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { endPersonLink } from "./person-links.js";
import {
  endPersonMatch,
  listPersonMatches,
  offerPersonMatch,
  personMatchTimes,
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
    [calendars, afterCalendar] = [[], async () => undefined];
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
});
