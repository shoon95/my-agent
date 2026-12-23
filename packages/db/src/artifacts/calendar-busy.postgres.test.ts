import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { createWorkspaceCalendarEntry, deleteWorkspaceCalendarEntry } from "./calendar.js";
import { readCalendarBusy } from "./calendar-busy.js";
import { createCollection, saveCollectionRecord } from "./collections.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

describe.skipIf(!enabled)("readCalendarBusy (PostgreSQL)", () => {
  type Person = Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let ann: Person;
  let bea: Person;

  const at = (time: string) => new Date(`2027-03-${time}:00.000Z`);
  const range = { from: at("10T00:00"), to: at("12T00:00") };
  const read = (who: Person, forEveryone = false) =>
    readCalendarBusy(prisma, who, range, forEveryone);
  /** 시작 시각 순서의 [시작, 끝]. */
  async function spans(who: Person) {
    const result = await read(who);
    if (!("busy" in result)) throw new Error(result.unreadable);
    const short = (date: Date | null) => date?.toISOString().slice(8, 16) ?? null;
    return result.busy
      .map(({ startsAt, endsAt }) => [short(startsAt), short(endsAt)])
      .sort(([a], [b]) => a!.localeCompare(b!));
  }
  const add = (
    who: Person,
    startsAt: string,
    endsAt: string | null = null,
    more: { status?: "planned" | "cancelled"; allDay?: boolean; memberUserId?: string } = {},
  ) =>
    runAsTenant(who, () =>
      createWorkspaceCalendarEntry(
        prisma,
        who,
        {
          title: "Private title",
          startsAt: at(startsAt).toISOString(),
          endsAt: endsAt && at(endsAt).toISOString(),
          allDay: more.allDay ?? false,
          status: more.status ?? "planned",
        },
        { memberUserId: more.memberUserId },
      ),
    );
  async function person() {
    const made = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "test", address: `busy-${randomUUID()}` }),
    );
    await system.user.update({ where: { id: made.userId }, data: { labs: ["calendar"] } });
    return made;
  }

  beforeAll(() => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });
  beforeEach(async () => {
    [ann, bea] = [await person(), await person()];
  });
  afterEach(async () => {
    for (const { userId, spaceId } of [ann, bea]) {
      await system.messagingIdentity.deleteMany({ where: { userId } });
      await system.organization.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: userId } });
    }
  });
  afterAll(async () => {
    await close?.();
  });

  it("reads the start and end of what is on the person's calendar, and of nothing else", async () => {
    await add(ann, "10T03:00", null, { memberUserId: ann.userId });
    await add(ann, "10T04:00", null, { status: "cancelled" });
    const deleted = await add(ann, "10T05:00");
    await runAsTenant(ann, () => deleteWorkspaceCalendarEntry(prisma, ann, deleted.recordId!));
    await add(bea, "10T06:00");
    await runAsTenant(ann, async () => {
      const fields = [{ id: "title", name: "Title", type: "text" as const, primary: true }];
      const tasks = await createCollection(prisma, ann, { name: "Tasks", fields });
      const startsAt = at("10T07:00").toISOString();
      await saveCollectionRecord(prisma, ann, { collectionId: tasks.id, values: {}, startsAt });
    });
    // 이 공간에 있던 사람이 남긴 비공개 달력.
    const { collectionId } = await add(ann, "10T01:00", "10T02:00");
    const left = await system.collection.findUniqueOrThrow({ where: { id: collectionId! } });
    const { id } = await system.collection.create({
      data: {
        ...left,
        id: `busy-${randomUUID()}`,
        memberUserId: bea.userId,
        fields: [],
        views: [],
      },
    });
    await system.collectionRecord.create({
      data: { spaceId: ann.spaceId, collectionId: id, values: {}, startsAt: at("10T09:00") },
    });
    await system.routine.create({
      data: {
        spaceId: ann.spaceId,
        userId: ann.userId,
        botId: ann.botId,
        threadId: ann.threadId,
        name: "Daily",
        prompt: "Say hi",
        crons: ["0 8 * * *"],
        timezone: "UTC",
      },
    });
    const mine = [
      ["10T01:00", "10T02:00"],
      ["10T03:00", null],
      ["10T04:00", null],
    ];
    expect(await spans(ann)).toEqual(mine);
    // 누구의 요청 안에서 부르든 그 사람의 권한으로 읽는다.
    expect(await runAsTenant(bea, () => spans(ann))).toEqual(mine);
    expect(await spans(bea)).toEqual([["10T06:00", null]]);

    // 제목이 든 칸은 풀 수 없어도 상관없다. 그 칸을 읽지 않는다.
    await system.$executeRaw`UPDATE collection_records
      SET "values" = '{"$sealed":"rkz1:no-such-key:broken"}'::jsonb WHERE "spaceId" = ${ann.spaceId}`;
    const whole = system.collectionRecord.findMany({ where: { spaceId: ann.spaceId } });
    await expect(whole).rejects.toThrow("Encrypted content");
    const result = await read(ann);
    expect(result).toEqual({ busy: expect.any(Array) });
    for (const entry of (result as { busy: object[] }).busy)
      expect(Object.keys(entry).sort()).toEqual(["allDay", "endsAt", "startsAt"]);
    expect(await spans(ann)).toEqual(mine);
  });

  it("reaches past the days for entries that run into them", async () => {
    await add(ann, "01T00:00", "31T00:00");
    await add(ann, "09T09:00", null, { allDay: true });
    await add(ann, "12T09:00", null, { allDay: true });
    await add(ann, "05T00:00", "06T00:00");
    await add(ann, "15T00:00");
    expect(await spans(ann)).toEqual([
      ["01T00:00", "31T00:00"],
      ["09T09:00", null],
      ["12T09:00", null],
    ]);
    const { busy } = (await read(ann)) as { busy: { startsAt: Date; allDay: boolean }[] };
    expect(busy.filter(({ allDay }) => allDay).map(({ startsAt }) => startsAt)).toEqual(
      expect.arrayContaining([at("09T09:00"), at("12T09:00")]),
    );
  });

  it("counts the person's own meetings", async () => {
    const meeting = (
      status: string,
      startsAt: string,
      closedAt: string | null = null,
      userId = ann.userId,
    ) =>
      system.meetingSession.create({
        data: {
          spaceId: ann.spaceId,
          userId,
          botId: ann.botId,
          provider: "offline",
          platform: "meet",
          status,
          scheduledFor: at(startsAt),
          closedAt: closedAt && at(closedAt),
          expiresAt: at("20T00:00"),
        },
      });
    await meeting("ready", "10T01:00", "10T01:40");
    await meeting("failed", "10T02:00");
    await meeting("reserved", "10T03:00");
    await meeting("scheduled", "10T03:30");
    // 이 공간에 있던 사람의 회의.
    await meeting("ready", "10T05:00", null, bea.userId);
    for (const [userId, startsAt] of [
      [ann.userId, "10T04:00"],
      [bea.userId, "10T06:00"],
    ] as const) {
      const connectionId = `busy-${randomUUID()}`;
      await system.meetingCalendarConnection.create({
        data: { id: connectionId, spaceId: ann.spaceId, userId, provider: "offline" },
      });
      const booking = { connectionId, eventId: "event", sessionId: "session", configDigest: "d" };
      await system.meetingCalendarBooking.create({ data: { ...booking, startsAt: at(startsAt) } });
    }
    expect(await spans(ann)).toEqual([
      ["10T01:00", "10T01:40"],
      ["10T03:30", null],
      ["10T04:00", null],
    ]);
  });

  it("stops instead of leaving entries out", async () => {
    const { collectionId } = await add(ann, "10T01:00");
    const many = Array.from({ length: 499 }, () => ({
      spaceId: ann.spaceId,
      collectionId: collectionId!,
      values: {},
      startsAt: at("10T01:00"),
    }));
    await system.collectionRecord.createMany({ data: many });
    expect(await spans(ann)).toHaveLength(500);
    await add(ann, "10T02:00");
    expect(await read(ann)).toEqual({ unreadable: "too_many" });
  });

  it("reads only an active account's calendar that is on and used alone", async () => {
    await add(ann, "10T01:00");
    const user = (data: object) => system.user.update({ where: { id: ann.userId }, data });
    const space = (data: object) => system.space.update({ where: { id: ann.spaceId }, data });

    await user({ labs: [] });
    expect(await read(ann)).toEqual({ unreadable: "calendar_off" });
    expect(await read(ann, true)).toMatchObject({ busy: [{}] });
    await user({ labs: ["calendar"], deactivatedAt: new Date() });
    expect(await read(ann)).toEqual({ unreadable: "account_off" });
    await user({ deactivatedAt: null });

    await space({ deletingAt: new Date() });
    expect(await read(ann)).toEqual({ unreadable: "shared_space" });
    const { organizationId } = await space({ deletingAt: null });
    expect(await read(ann)).toMatchObject({ busy: [{}] });
    expect(await read({ ...bea, spaceId: ann.spaceId })).toEqual({ unreadable: "shared_space" });
    const id = `busy-${randomUUID()}`;
    const member = { id, userId: bea.userId, role: "member", createdAt: new Date() };
    await system.member.create({ data: { ...member, organizationId } });
    const joined = { spaceId: ann.spaceId, userId: bea.userId };
    if (!(await system.spaceMember.count({ where: joined })))
      await system.spaceMember.create({
        data: { ...member, spaceId: ann.spaceId, organizationId },
      });
    expect(await read(ann)).toEqual({ unreadable: "shared_space" });
    expect(await read({ ...bea, spaceId: ann.spaceId })).toEqual({ unreadable: "shared_space" });
  });
});
