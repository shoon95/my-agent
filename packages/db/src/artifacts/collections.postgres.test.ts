import { randomUUID } from "node:crypto";
import { COLLECTION_MAX_FIELDS } from "@rakazo/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import {
  createWorkspaceCalendarEntry,
  listWorkspaceCalendarRange,
  updateWorkspaceCalendarEntry,
} from "./calendar.js";
import {
  archiveCollectionRecord,
  createCollection,
  listCollectionRecordRelations,
  listCollectionRecords,
  listCollections,
  saveCollectionRecord,
  updateCollection,
} from "./collections.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(databaseUrl);

describe.skipIf(!enabled)("collections & calendar (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let owner: Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  let outsider: Awaited<ReturnType<typeof provisionMessagingIdentity>>;

  beforeAll(() => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
  });

  afterAll(async () => {
    await close?.();
  });

  beforeEach(async () => {
    owner = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "test",
        address: `collections-owner-${randomUUID()}`,
      }),
    );
    outsider = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "test",
        address: `collections-outsider-${randomUUID()}`,
      }),
    );
  });

  afterEach(async () => {
    for (const id of [owner, outsider]) {
      await system.messagingIdentity.deleteMany({ where: { userId: id.userId } });
      await system.organization.deleteMany({ where: { id: id.spaceId } });
      await system.user.deleteMany({ where: { id: id.userId } });
    }
  });

  it("enforces RLS across all 5 tables and isolates tenants", async () => {
    const ownerActor = { spaceId: owner.spaceId, userId: owner.userId };
    const outsiderActor = { spaceId: outsider.spaceId, userId: outsider.userId };

    const col = await runAsTenant(ownerActor, () =>
      createCollection(prisma, ownerActor, {
        name: "Contacts",
        fields: [{ id: "title", name: "Name", type: "text", primary: true }],
      }),
    );
    const rec = await runAsTenant(ownerActor, () =>
      saveCollectionRecord(prisma, ownerActor, {
        collectionId: col.id,
        values: { title: "Ada Lovelace" },
        keys: [{ kind: "email", value: "Ada@Example.com" }],
      }),
    );
    await runAsTenant(ownerActor, () =>
      prisma.collectionRecordActivity.create({
        data: {
          spaceId: owner.spaceId,
          recordId: rec.id,
          kind: "email",
          sourceId: "msg-1",
          occurredAt: new Date("2026-06-01T10:00:00Z"),
        },
      }),
    );

    expect(await runAsTenant(outsiderActor, () => listCollections(prisma, outsiderActor))).toEqual(
      [],
    );
    expect(
      await runAsTenant(outsiderActor, () => prisma.collectionRecord.findMany()),
    ).toEqual([]);
    expect(
      await runAsTenant(outsiderActor, () => prisma.collectionRecordKey.findMany()),
    ).toEqual([]);
    expect(
      await runAsTenant(outsiderActor, () => prisma.collectionRecordRelation.findMany()),
    ).toEqual([]);
    expect(
      await runAsTenant(outsiderActor, () => prisma.collectionRecordActivity.findMany()),
    ).toEqual([]);
  });

  it("enforces partial unique index on Collection(spaceId, kind, memberUserId)", async () => {
    const ownerActor = { spaceId: owner.spaceId, userId: owner.userId };
    await runAsTenant(ownerActor, () =>
      createCollection(prisma, ownerActor, {
        name: "Calendar",
        kind: "calendar",
        fields: [{ id: "title", name: "Title", type: "text", primary: true }],
      }),
    );
    await expect(
      runAsTenant(ownerActor, () =>
        createCollection(prisma, ownerActor, {
          name: "Duplicate Calendar",
          kind: "calendar",
          fields: [{ id: "title", name: "Title", type: "text", primary: true }],
        }),
      ),
    ).rejects.toThrow(/already exists/i);
  });

  it("enforces SidebarPin XOR CHECK constraint between pageId and collectionId", async () => {
    const ownerActor = { spaceId: owner.spaceId, userId: owner.userId };
    const col = await runAsTenant(ownerActor, () =>
      createCollection(prisma, ownerActor, {
        name: "Tasks",
        fields: [{ id: "title", name: "Title", type: "text", primary: true }],
      }),
    );
    const page = await system.page.create({
      data: { spaceId: owner.spaceId, userId: owner.userId, title: "Home" },
      select: { id: true },
    });

    await expect(
      system.sidebarPin.create({
        data: {
          spaceId: owner.spaceId,
          userId: owner.userId,
          pageId: null,
          collectionId: null,
          position: 1024,
        },
      }),
    ).rejects.toThrow();

    await expect(
      system.sidebarPin.create({
        data: {
          spaceId: owner.spaceId,
          userId: owner.userId,
          pageId: page.id,
          collectionId: col.id,
          position: 2048,
        },
      }),
    ).rejects.toThrow();
  });

  it("supports 1-to-many normalized keys, unarchive-on-save, and cascading relations", async () => {
    const ownerActor = { spaceId: owner.spaceId, userId: owner.userId };
    const people = await runAsTenant(ownerActor, () =>
      createCollection(prisma, ownerActor, {
        name: "People",
        fields: [
          { id: "name", name: "Name", type: "text", primary: true },
          { id: "org", name: "Org", type: "relation" },
        ],
      }),
    );
    const orgs = await runAsTenant(ownerActor, () =>
      createCollection(prisma, ownerActor, {
        name: "Orgs",
        fields: [{ id: "name", name: "Name", type: "text", primary: true }],
      }),
    );

    const org = await runAsTenant(ownerActor, () =>
      saveCollectionRecord(prisma, ownerActor, {
        collectionId: orgs.id,
        values: { name: "Acme" },
        keys: [{ kind: "domain", value: "https://www.Acme.com/about" }],
      }),
    );
    expect(org.keys).toEqual([{ kind: "domain", value: "acme.com" }]);

    const person = await runAsTenant(ownerActor, () =>
      saveCollectionRecord(prisma, ownerActor, {
        collectionId: people.id,
        values: { name: "Grace Hopper" },
        keys: [
          { kind: "email", value: "Grace@Acme.com" },
          { kind: "handle", value: "@GraceH" },
        ],
        relations: { org: [org.id] },
      }),
    );
    expect(person.keys).toHaveLength(2);

    const rels = await runAsTenant(ownerActor, () =>
      listCollectionRecordRelations(prisma, ownerActor, orgs.id, org.id),
    );
    expect(rels).toHaveLength(1);
    expect(rels[0]!.direction).toBe("incoming");
    expect(rels[0]!.recordId).toBe(person.id);

    await runAsTenant(ownerActor, () =>
      archiveCollectionRecord(prisma, ownerActor, people.id, person.id, true),
    );
    expect(
      await runAsTenant(ownerActor, () =>
        listCollectionRecords(prisma, ownerActor, { collectionId: people.id }),
      ),
    ).toEqual([]);

    // Saving by normalized key unarchives and updates the same record.
    const revived = await runAsTenant(ownerActor, () =>
      saveCollectionRecord(prisma, ownerActor, {
        collectionId: people.id,
        values: { name: "Admiral Grace Hopper" },
        keys: [{ kind: "email", value: "grace@acme.com" }],
      }),
    );
    expect(revived.id).toBe(person.id);
    expect(revived.archivedAt).toBeNull();
    expect(revived.values.name).toBe("Admiral Grace Hopper");

    // Deleting the target record cascades the relation row.
    await system.collectionRecord.delete({ where: { id: org.id } });
    expect(
      await runAsTenant(ownerActor, () =>
        listCollectionRecordRelations(prisma, ownerActor, people.id, person.id),
      ),
    ).toEqual([]);
  });

  it("projects dated records and calendar entries into calendar range", async () => {
    const ownerActor = { spaceId: owner.spaceId, userId: owner.userId };
    const created = await runAsTenant(ownerActor, () =>
      createWorkspaceCalendarEntry(prisma, ownerActor, {
        title: "Launch review",
        startsAt: "2026-07-10T14:00:00.000Z",
        endsAt: "2026-07-10T15:00:00.000Z",
        allDay: false,
        status: "planned",
        notes: "Bring checklist",
      }),
    );
    expect(created.title).toBe("Launch review");

    const range = await runAsTenant(ownerActor, () =>
      listWorkspaceCalendarRange(prisma, ownerActor, {
        from: new Date("2026-07-01T00:00:00.000Z"),
        to: new Date("2026-07-31T00:00:00.000Z"),
      }),
    );
    expect(range.some((entry) => entry.recordId === created.recordId)).toBe(true);
  });

  it("adds the place field to a calendar made before places, once and only when one is saved", async () => {
    const actor = { spaceId: owner.spaceId, userId: owner.userId };
    const as = <T>(fn: () => Promise<T>) => runAsTenant(actor, fn);
    const collection = async (kind: string | null) =>
      (await as(() => listCollections(prisma, actor))).find((found) => found.kind === kind)!;
    const calendar = () => collection("calendar");
    const add = (location?: string) =>
      as(() =>
        createWorkspaceCalendarEntry(prisma, actor, {
          ...{ title: "Dentist", startsAt: "2026-07-10T14:00:00.000Z" },
          ...{ allDay: false, status: "planned", location },
        }),
      );
    const change = (recordId: string, more: object) =>
      as(() => updateWorkspaceCalendarEntry(prisma, actor, { recordId, ...more }));
    const places = async () => {
      const [from, to] = [new Date("2026-07-01T00:00:00Z"), new Date("2026-07-31T00:00:00Z")];
      const entries = await as(() => listWorkspaceCalendarRange(prisma, actor, { from, to }));
      return entries.map((entry) => entry.location).sort();
    };

    const contacts = { name: "Contacts", fields: [{ id: "title", name: "Name", type: "text" }] };
    await as(() => createCollection(prisma, actor, contacts as never));
    const first = (await add()).recordId!;
    const { id: collectionId, fields } = await calendar();
    const place = { id: "location", name: "Location", type: "text" };
    expect(fields.at(-1)).toEqual(place);
    const people = { id: "people", name: "People", type: "number" as const };
    const old = [...fields.filter((field) => field.id !== "location"), people];
    const setFields = (now: typeof fields) =>
      as(() => updateCollection(prisma, actor, { collectionId, fields: now }));
    await setFields(old);
    await add();
    await change(first, { notes: "Bring card" });
    expect(await places()).toEqual([null, null]);
    expect((await calendar()).fields).toEqual(old);

    const one = () => add("Pier 39");
    const other = () => change(first, { location: "Coit Tower" });
    for (const saves of [[one], [other], [one, other, one, one]]) {
      await setFields(old);
      await Promise.all(saves.map((save) => save()));
      expect((await calendar()).fields).toEqual([...old, place]);
    }
    expect(await places()).toEqual(["Coit Tower", ...Array(4).fill("Pier 39"), null]);
    expect((await collection(null)).fields).toEqual([expect.objectContaining({ id: "title" })]);

    expect(await change(first, { title: "Checkup" })).toMatchObject({
      ...{ title: "Checkup", notes: "Bring card", location: "Coit Tower" },
    });
    expect((await change(first, { location: null })).location).toBeNull();

    // A field someone made with the same id stays theirs, and so do its values.
    const own = { id: "location", name: "Office", type: "multi_select" as const };
    await setFields([...old, own]);
    const values = { location: ["hq"] };
    await as(() => saveCollectionRecord(prisma, actor, { collectionId, recordId: first, values }));
    const taken = { code: "CONFLICT", message: expect.stringContaining("not text") };
    await expect(add("Pier 39")).rejects.toMatchObject(taken);
    await expect(change(first, { location: "Pier 39" })).rejects.toMatchObject(taken);
    expect((await change(first, { title: "Dentist", location: null })).location).toBeNull();
    expect((await calendar()).fields).toEqual([...old, own]);
    const kept = await as(() =>
      prisma.collectionRecord.findUniqueOrThrow({ where: { id: first } }),
    );
    expect(kept.values).toMatchObject({ title: "Dentist", ...values });

    // The same when that field appears while a place is being saved.
    await setFields(old);
    const findFirst = async ({ args, query }: { args: object; query: (a: object) => unknown }) => {
      const found = await query(args);
      await setFields([...old, own]);
      return found;
    };
    const racing = prisma.$extends({ query: { collectionRecord: { findFirst } } });
    const late = { recordId: first, location: "Pier 39" };
    await expect(
      as(() => updateWorkspaceCalendarEntry(racing as never, actor, late)),
    ).rejects.toMatchObject(taken);

    // A calendar with every field it may have keeps the place, and its fields can still be changed.
    const more = Array.from({ length: COLLECTION_MAX_FIELDS - old.length }, (_, i) => `f${i}`);
    const full = [...old, ...more.map((id) => ({ id, name: id, type: "text" as const }))];
    await setFields(full);
    expect((await add("Pier 39")).location).toBe("Pier 39");
    expect((await calendar()).fields).toEqual(full);
    await setFields(full.slice(1));
    await add("Pier 39");
    expect((await calendar()).fields).toEqual([...full.slice(1), place]);
  });

  it("leaves routines out of the days their owner paused them all", async () => {
    const ownerActor = { spaceId: owner.spaceId, userId: owner.userId };
    const daily = { crons: ["0 9 * * *"], active: true, prompt: "p", spaceId: owner.spaceId };
    await system.routine.createMany({
      data: [
        { ...daily, botId: owner.botId, userId: owner.userId, name: "Mine" },
        { ...daily, botId: owner.botId, userId: outsider.userId, name: "Theirs" },
      ],
    });
    await system.spaceMember.updateMany({
      where: ownerActor,
      data: {
        routinesPausedAt: new Date("2030-01-02T09:00:00Z"),
        routinesResumeAt: new Date("2030-01-04T09:00:00Z"),
      },
    });
    const days = async (title: string) =>
      (
        await runAsTenant(ownerActor, () =>
          listWorkspaceCalendarRange(prisma, ownerActor, {
            from: new Date("2030-01-01T00:00:00Z"),
            to: new Date("2030-01-06T00:00:00Z"),
          }),
        )
      )
        .filter((entry) => entry.title === title)
        .map((entry) => Number(entry.startsAt.slice(8, 10)));
    expect(await days("Mine")).toEqual([1, 4, 5]);
    expect(await days("Theirs")).toEqual([1, 2, 3, 4, 5]);

    await system.spaceMember.updateMany({ where: ownerActor, data: { routinesResumeAt: null } });
    expect(await days("Mine")).toEqual([1]);
  });
});
