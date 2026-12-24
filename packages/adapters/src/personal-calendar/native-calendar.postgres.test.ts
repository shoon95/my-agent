import { randomUUID } from "node:crypto";
import type { CalendarOperation, LocationOperation, NotesOperation } from "@rakazo/contracts";
import { NATIVE_CALENDAR_WINDOW_MS } from "@rakazo/contracts";
import { toolEffectIdempotencyKey } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  contentEncryptionStatus,
  createDb,
  createThreadEvents,
  createThreadMessage,
  LocalKeyProvider,
  loadRunTurnState,
  provisionMessagingIdentity,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { saveTurnCheckpoint } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import {
  claimNativeCalendar,
  finishNativeCalendar,
  nativeCalendarDeviceDigest,
  nativeCalendarScope,
  nativeWriteReceipt,
  pendingNativeCalendar,
  pruneExpiredNativeCalendarRequests,
  requestNativeCalendar,
} from "./native-calendar.js";
import { recoverNativeWrite } from "./recover-native-write.js";
import { calendarTool } from "./run-calendar-tool.js";
import { macAppTool } from "./run-mac-app-tool.js";

const url = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;

describe.skipIf(!url)("native device execution", () => {
  const lease = { owner: "test-worker", fence: 1 };
  const calendar = { source: "device", accountId: "account", calendarId: "calendar" } as const;
  const operation: CalendarOperation = {
    action: "create_calendar_event",
    input: {
      calendar,
      event: {
        title: "Example event",
        timing: {
          allDay: false,
          start: "2026-12-29T14:00:00+01:00",
          end: "2026-12-29T15:00:00+01:00",
          timeZone: "Europe/Paris",
        },
      },
    },
  };

  let db: ReturnType<typeof createDb>;
  let system: ReturnType<typeof asSystem<typeof db.prisma>>;
  let events: ReturnType<typeof createThreadEvents>;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  let sessionId: string;
  const deviceDigest = nativeCalendarDeviceDigest("test device");

  const macDigest = nativeCalendarDeviceDigest("mac-v1:test");
  beforeAll(async () => {
    db = createDb(url as string, {
      keyProvider: new LocalKeyProvider([{ id: "test-key", key: Buffer.alloc(32, 1) }]),
      encryptContent: true,
    });
    system = asSystem(db.prisma);
    events = createThreadEvents(db.prisma, new InMemoryRealtimeFanout());
    const { userId, spaceId, botId, threadId } = await provisionMessagingIdentity(system, {
      provider: "email",
      address: `calendar-${randomUUID()}@example.test`,
    });
    identity = { userId, spaceId, botId, threadId };
    sessionId = randomUUID();
    await system.session.create({
      data: {
        id: sessionId,
        userId,
        token: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
  });

  afterAll(async () => {
    if (identity) await system.user.delete({ where: { id: identity.userId } });
    if (db) await db.pool.end();
  });

  async function run(
    trigger = "user",
    nativeCalendarSessionId: string | null = sessionId,
    digest = deviceDigest,
    nativeDeviceApps?: string[],
  ) {
    const source = await createThreadMessage(system, {
      threadId: identity.threadId,
      role: "user",
      authorUserId: identity.userId,
      blocks: [{ kind: "text", text: "Calendar fixture" }],
      nativeCalendarSessionId: nativeCalendarSessionId ?? undefined,
      nativeCalendarDeviceDigest: nativeCalendarSessionId ? digest : undefined,
      nativeDeviceApps,
    });
    const task = await system.task.create({
      data: { ...identity, prompt: "Calendar fixture", status: "running" },
    });
    return system.run.create({
      data: {
        ...identity,
        sourceMessageId: source.id,
        taskId: task.id,
        trigger,
        status: "running",
        leaseOwner: lease.owner,
        leaseFence: lease.fence,
        leaseExpiresAt: new Date(Date.now() + 10 * 60_000),
      },
    });
  }

  it("delivers to the originating session and claims once, with encrypted content and a replayable result", async () => {
    const record = await run();
    const { userId, spaceId, botId, threadId } = identity;
    const origin = { userId, spaceId, sessionId, deviceDigest };
    const otherPhone = { ...origin, sessionId: "different-session" };
    const inTenant = <T>(work: () => Promise<T>) => runAsTenant(origin, work);
    const deps = { prisma: db.prisma, events };
    const signal = new AbortController();
    const result = inTenant(() =>
      requestNativeCalendar(deps, record, lease, operation, signal.signal),
    );
    const settled = Promise.allSettled([result]);
    try {
      const [pending] = await vi.waitFor(
        async () => {
          const rows = await inTenant(() => pendingNativeCalendar(db.prisma, origin, botId));
          expect(rows).toHaveLength(1);
          return rows;
        },
        { timeout: 8_000 },
      );
      const target = { id: pending!.id, runId: record.id, threadId };
      expect(pending!.remainingMs).toBeGreaterThan(0);
      expect(pending!.remainingMs).toBeLessThanOrEqual(NATIVE_CALENDAR_WINDOW_MS);
      const [raw] = await inTenant(
        () =>
          db.prisma.$queryRaw<Array<{ operation: unknown }>>`
          SELECT operation FROM native_calendar_requests WHERE id = ${target.id}`,
      );
      expect(raw?.operation).toBeTruthy();
      expect(JSON.stringify(raw?.operation)).not.toContain("Example event");
      expect(await inTenant(() => pendingNativeCalendar(db.prisma, otherPhone, botId))).toEqual([]);
      expect(await inTenant(() => claimNativeCalendar(db.prisma, otherPhone, target))).toBeNull();
      const copy = { ...origin, deviceDigest: "not-the-device-key" };
      expect(await inTenant(() => claimNativeCalendar(db.prisma, copy, target))).toBeNull();
      expect(
        await inTenant(() =>
          claimNativeCalendar(db.prisma, origin, { ...target, threadId: "other" }),
        ),
      ).toBeNull();
      expect(
        await inTenant(() => claimNativeCalendar(db.prisma, origin, { ...target, runId: "other" })),
      ).toBeNull();

      const claims = await inTenant(() =>
        Promise.all([
          claimNativeCalendar(db.prisma, origin, target),
          claimNativeCalendar(db.prisma, origin, target),
        ]),
      );
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(
        await inTenant(() =>
          finishNativeCalendar(deps, otherPhone, target, { status: "cancelled" }),
        ),
      ).toBe(false);
      const saved = { status: "ok", data: { id: "native-event", calendar } } as const;
      const differentAttempt = { ...target, attemptId: randomUUID() };
      expect(
        await inTenant(() => claimNativeCalendar(db.prisma, origin, differentAttempt)),
      ).toBeNull();
      expect(
        await inTenant(() => finishNativeCalendar(deps, origin, differentAttempt, saved)),
      ).toBe(false);
      expect(await inTenant(() => finishNativeCalendar(deps, origin, target, saved))).toBe(true);
      await expect(result).resolves.toEqual(saved);
      expect(await inTenant(() => finishNativeCalendar(deps, origin, target, saved))).toBe(false);
      expect(
        await inTenant(() => requestNativeCalendar(deps, record, lease, operation, signal.signal)),
      ).toEqual(saved);
    } finally {
      signal.abort();
      await settled;
    }
  }, 20_000);

  it.each(["read", "write", "health"])(
    "settles a rejected %s result from the claimed attempt",
    async (kind) => {
      const digest = kind === "health" ? deviceDigest : macDigest;
      const record = await run("user", sessionId, digest, ["health"]);
      const { userId, spaceId, threadId } = identity;
      const origin = { userId, spaceId, sessionId, deviceDigest: digest };
      const deps = { prisma: db.prisma, events };
      const op = {
        read: { action: "search_notes", input: { query: "test" } },
        write: operation,
        health: { action: "read_phone_health", input: { days: 2 } },
      }[kind]!;
      const target = { id: randomUUID(), runId: record.id, threadId, attemptId: randomUUID() };
      await system.nativeCalendarRequest.create({
        data: {
          ...origin,
          id: target.id,
          runId: record.id,
          status: "pending",
          operation: op,
          expiresAt: new Date(Date.now() + 30000),
        },
      });
      await runAsTenant(origin, async () => {
        expect(await claimNativeCalendar(db.prisma, origin, target)).toBeTruthy();
        const event = { id: "native-event", calendar: { ...calendar, calendarId: "other" } };
        const oneDay = { days: [{ date: "2026-12-24", steps: 48271 }] };
        const bad = { status: "ok", data: kind === "health" ? oneDay : event } as const;
        expect(
          await finishNativeCalendar(deps, origin, { ...target, attemptId: randomUUID() }, bad),
        ).toBe(false);
        expect(await finishNativeCalendar(deps, origin, target, bad)).toBe(false);
        const row = await db.prisma.nativeCalendarRequest.findUniqueOrThrow({
          where: { id: target.id },
        });
        expect(row.status).toBe("finished");
        expect(row.result).toEqual({ status: kind === "write" ? "uncertain" : "unavailable" });
      });
    },
  );

  it("recovers a lost claim and completed Mac receipt without reusing a different occurrence", async () => {
    const record = await run("user", sessionId, macDigest);
    const { userId, spaceId, threadId } = identity;
    const origin = { userId, spaceId, sessionId, deviceDigest: macDigest };
    const deps = { prisma: db.prisma, events };
    const notes: NotesOperation = {
      action: "create_note",
      input: { title: "Test", text: "Hello" },
    };
    const key = (occurrence: number) =>
      toolEffectIdempotencyKey(record.id, notes.action, notes.input, occurrence);
    const target = { id: key(0), runId: record.id, threadId, attemptId: randomUUID() };
    const other = { ...target, attemptId: randomUUID() };
    await system.nativeCalendarRequest.create({
      data: {
        ...origin,
        id: target.id,
        runId: record.id,
        status: "pending",
        operation: notes,
        expiresAt: new Date(Date.now() + 5000),
      },
    });
    await runAsTenant(origin, async () => {
      const claim = () => claimNativeCalendar(db.prisma, origin, target);
      expect(await claim()).toBeTruthy();
      expect(await claim()).toBeTruthy();
      expect(await claimNativeCalendar(db.prisma, origin, other)).toBeNull();
      const row = await db.prisma.nativeCalendarRequest.findUniqueOrThrow({
        where: { id: target.id },
      });
      expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(90_000);
      const saved = {
        status: "ok",
        data: {
          id: "new-note",
          title: "Test",
          folder: "Notes",
          modifiedAt: new Date().toISOString(),
        },
      } as const;
      expect(await finishNativeCalendar(deps, origin, other, saved)).toBe(false);
      const signal = AbortSignal.timeout(5000);
      const recovering = {
        ...deps,
        events: {
          ...events,
          async *followSpaceChanges(scope: string) {
            expect(scope).toBe(nativeCalendarScope(origin));
            const followUp = await createThreadMessage(system, {
              threadId,
              role: "user",
              authorUserId: userId,
              blocks: [{ kind: "text", text: "Another device" }],
            });
            await system.steeringMessage.create({
              data: { messageId: followUp.id, botId: identity.botId, userId, runId: record.id },
            });
            expect(await claim()).toBeNull();
            expect(await finishNativeCalendar(deps, origin, other, saved)).toBe(false);
            expect(await finishNativeCalendar(deps, origin, target, saved)).toBe(true);
            yield "nativeCalendar" as const;
          },
        },
      };
      expect(await nativeWriteReceipt(recovering, record, target.id, signal)).toEqual(saved);
      expect(await nativeWriteReceipt(deps, record, target.id, signal)).toEqual(saved);
      expect(await nativeWriteReceipt(deps, record, key(1), signal)).toBeUndefined();
      expect(
        await requestNativeCalendar(
          deps,
          record,
          lease,
          notes,
          new AbortController().signal,
          target.id,
        ),
      ).toEqual({ status: "unavailable" });
    });
  });

  /** A write the device may claim until `expiresAt`, and the origin that may claim it. */
  async function pendingWrite(expiresAt: Date) {
    const record = await run();
    const { userId, spaceId, threadId } = identity;
    const origin = { userId, spaceId, sessionId, deviceDigest };
    const target = { id: randomUUID(), runId: record.id, threadId, attemptId: randomUUID() };
    const row = { ...origin, id: target.id, runId: record.id, status: "pending", operation };
    await system.nativeCalendarRequest.create({ data: { ...row, expiresAt } });
    const wait = () =>
      requestNativeCalendar(
        { prisma: db.prisma, events },
        record,
        lease,
        operation,
        new AbortController().signal,
        target.id,
      );
    return { origin, target, row, wait };
  }

  it("does not report a request as expired while a claim made in time is being saved", async () => {
    const expiresAt = new Date(Date.now() + 1_500);
    const { origin, target, wait } = await pendingWrite(expiresAt);
    const claimed = deferred<number>();
    const save = deferred();
    const claim = system.$transaction(async (tx) => {
      await tx.nativeCalendarRequest.update({
        where: { id: target.id },
        data: {
          status: "claimed",
          result: { attemptId: target.attemptId },
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const [own] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      claimed.resolve(own.pid);
      await save.promise;
    });
    const claiming = await claimed.promise;
    const settled = vi.fn();
    const result = runAsTenant(origin, wait).finally(settled);
    await vi.waitFor(
      async () => {
        const [blocked] = await system.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) FROM pg_stat_activity WHERE ${claiming} = ANY(pg_blocking_pids(pid))`;
        expect(Number(blocked!.count)).toBeGreaterThan(0);
      },
      { timeout: 8_000 },
    );
    expect(Date.now()).toBeGreaterThanOrEqual(expiresAt.getTime());
    expect(settled).not.toHaveBeenCalled();
    save.resolve();
    await claim;
    const saved = { status: "ok", data: { id: "native-event", calendar } } as const;
    const deps = { prisma: db.prisma, events };
    expect(await runAsTenant(origin, () => finishNativeCalendar(deps, origin, target, saved))).toBe(
      true,
    );
    await expect(result).resolves.toEqual(saved);
  }, 20_000);

  it("closes a request nobody claimed, so that a late device cannot start it", async () => {
    const { origin, target, wait } = await pendingWrite(new Date(Date.now() + 200));
    await runAsTenant(origin, async () => {
      expect(await wait()).toEqual({ status: "expired" });
      expect(await claimNativeCalendar(db.prisma, origin, target)).toBeNull();
      expect(await wait()).toEqual({ status: "expired" });
    });
    const row = await system.nativeCalendarRequest.findUniqueOrThrow({ where: { id: target.id } });
    expect(row).toMatchObject({ status: "finished", operation: null });
  });

  it("does not settle a newer attempt with the answer of an older one", async () => {
    const { origin, target, row } = await pendingWrite(new Date(Date.now() + 30_000));
    const newer = { ...target, attemptId: randomUUID() };
    await runAsTenant(origin, async () => {
      expect(await claimNativeCalendar(db.prisma, origin, target)).toBeTruthy();
      const { nativeCalendarRequest: requests } = db.prisma;
      const replaced = {
        run: db.prisma.run,
        nativeCalendarRequest: {
          updateMany: requests.updateMany.bind(requests),
          async findFirst(query: Parameters<typeof requests.findFirst>[0]) {
            const found = await requests.findFirst(query);
            await system.nativeCalendarRequest.delete({ where: { id: target.id } });
            await system.nativeCalendarRequest.create({
              data: { ...row, expiresAt: new Date(Date.now() + 30_000) },
            });
            expect(await claimNativeCalendar(db.prisma, origin, newer)).toBeTruthy();
            return found;
          },
        },
      } as unknown as typeof db.prisma;
      const failed = { status: "unavailable" } as const;
      const late = finishNativeCalendar({ prisma: replaced, events }, origin, target, failed);
      expect(await late).toBe(false);
      const deps = { prisma: db.prisma, events };
      const saved = { status: "ok", data: { id: "native-event", calendar } } as const;
      expect(await finishNativeCalendar(deps, origin, newer, saved)).toBe(true);
    });
  });

  it("refuses unattended or device-less runs", async () => {
    const deps = { prisma: db.prisma, events };
    for (const record of [await run("routine"), await run("user", null)]) {
      await expect(
        runAsTenant(identity, () =>
          requestNativeCalendar(deps, record, lease, operation, new AbortController().signal),
        ),
      ).resolves.toEqual({ status: "unavailable" });
    }
  });

  it.each([
    ["user", "phone", true],
    ["follow_up", "phone", false],
    ["follow_up", "Mac", true],
  ])("lets a %s run from a %s ask for its calendar: %s", async (trigger, device, calendar) => {
    const digest = device === "Mac" ? macDigest : deviceDigest;
    const apps = ["clock", "location", "contacts", "health"];
    const record = await run(trigger, sessionId, digest, apps);
    const { userId, spaceId, botId, threadId } = identity;
    const origin = { userId, spaceId, sessionId, deviceDigest: digest };
    const deps = { prisma: db.prisma, events: { ...events, async *followSpaceChanges() {} } };
    const { signal } = new AbortController();
    const denied = { status: "denied" } as const;
    const calendars = { action: "list_calendars", input: { source: "device" } } as const;
    const timer = { action: "start_phone_timer", input: { seconds: 60 } } as const;
    const place = { action: "get_current_location", input: {} } as const;
    const person = { action: "search_contacts", input: { query: "Jimin" } } as const;
    const health = { action: "read_phone_health", input: { days: 7 } } as const;
    await runAsTenant(origin, async () => {
      const others = [place, person, ...(device === "Mac" ? [] : [timer, health])];
      for (const asked of [calendars, operation, ...others]) {
        // What it may not ask for is not served either when it is there all the same.
        const allowed = calendar || (asked !== calendars && asked !== operation);
        expect(await requestNativeCalendar(deps, record, lease, asked, signal)).toEqual({
          status: allowed ? "expired" : "unavailable",
        });
        const [id, attemptId, runId] = [randomUUID(), randomUUID(), record.id];
        const target = { id, runId, threadId, attemptId };
        const expiresAt = new Date(Date.now() + 300_000);
        const row = { ...origin, id, runId, status: "pending", operation: asked, expiresAt };
        await system.nativeCalendarRequest.create({ data: row });
        const listed = await pendingNativeCalendar(db.prisma, origin, botId);
        const claimed = await claimNativeCalendar(db.prisma, origin, target);
        const data = { status: "claimed", result: { attemptId }, expiresAt };
        await system.nativeCalendarRequest.update({ where: { id }, data });
        const steps = [
          listed.some((row) => row.id === id),
          Boolean(claimed),
          Boolean(await claimNativeCalendar(db.prisma, origin, target)),
          await finishNativeCalendar(deps, origin, target, denied),
        ];
        // Only a write leaves a receipt to ask for again.
        if (asked === operation || asked === timer)
          steps.push(Boolean(await nativeWriteReceipt(deps, record, id, signal, asked === timer)));
        expect(steps).toEqual(steps.map(() => allowed));
        // Only a clock request that set nothing is made again.
        if (calendar && asked === operation)
          expect(await requestNativeCalendar(deps, record, lease, asked, signal, id)).toEqual(
            denied,
          );
      }
    });
    await system.nativeCalendarRequest.deleteMany({ where: { runId: record.id } });
  });

  it("keeps Mac apps off phone sessions", async () => {
    const deps = { prisma: db.prisma, events };
    const notes: NotesOperation = { action: "search_notes", input: { query: "Example" } };
    const phone = await run();
    await expect(
      runAsTenant(identity, () =>
        requestNativeCalendar(deps, phone, lease, notes, new AbortController().signal),
      ),
    ).resolves.toEqual({ status: "unsupported" });

    const mac = await run("user", sessionId, macDigest);
    const origin = {
      userId: identity.userId,
      spaceId: identity.spaceId,
      sessionId,
      deviceDigest: macDigest,
    };
    const signal = new AbortController();
    const result = runAsTenant(identity, () =>
      requestNativeCalendar(deps, mac, lease, notes, signal.signal),
    );
    const settled = Promise.allSettled([result]);
    try {
      const pending = await vi.waitFor(
        async () => {
          const rows = await runAsTenant(origin, () =>
            pendingNativeCalendar(db.prisma, origin, identity.botId),
          );
          const row = rows.find((row) => row.runId === mac.id);
          expect(row?.operation).toEqual(notes);
          return row!;
        },
        { timeout: 8_000 },
      );
      const target = { id: pending.id, runId: mac.id, threadId: identity.threadId };
      const item = {
        id: "note",
        title: "💬".slice(0, 1),
        folder: "Notes",
        modifiedAt: new Date().toISOString(),
      };
      await runAsTenant(origin, async () => {
        expect(await claimNativeCalendar(db.prisma, origin, target)).toBeTruthy();
        expect(
          await finishNativeCalendar(deps, origin, target, {
            status: "ok",
            data: { notes: [item] },
          }),
        ).toBe(true);
      });
      await expect(result).resolves.toMatchObject({
        status: "ok",
        data: { notes: [{ ...item, title: "\uFFFD" }] },
      });
    } finally {
      signal.abort();
      await settled;
    }
  }, 20_000);

  it("finds the event a device saved when the run stopped before hearing of it", async () => {
    const record = await run();
    const { userId, spaceId, botId, threadId } = identity;
    const origin = { userId, spaceId, sessionId, deviceDigest };
    const { action: name, input: args } = operation;
    const effectKey = toolEffectIdempotencyKey(record.id, name, args, 0);
    const call = { name, args, effectKey, finish: async (value: unknown) => value } as never;
    const signal = new AbortController();
    const ctx = {
      run: record,
      deps: { prisma: db.prisma, events },
      workerId: lease.owner,
      fence: lease.fence,
      state: {},
      trust: { receivedOutsideMessage: async () => false },
      context: { signal: signal.signal },
    } as unknown as RunContext;
    try {
      await runAsTenant(origin, async () => {
        const asked = calendarTool(ctx, call);
        const id = await vi.waitFor(async () => {
          const [row] = await pendingNativeCalendar(db.prisma, origin, botId);
          return row!.id;
        });
        const target = { id, runId: record.id, threadId };
        await claimNativeCalendar(db.prisma, origin, target);
        const saved = { status: "ok", data: { id: "native-event", calendar } } as const;
        await finishNativeCalendar({ prisma: db.prisma, events }, origin, target, saved);
        const answer = await asked;
        expect(JSON.stringify(answer)).toContain("native-event");
        expect(await recoverNativeWrite(ctx, call)).toEqual(answer);
      });
    } finally {
      signal.abort();
    }
  });

  it("saves the calendar names a device gave with the run that asked, and with no other", async () => {
    const { userId, spaceId, botId, threadId } = identity;
    const signal = new AbortController();
    const list = async (digest: string, name: string) => {
      const record = await run("user", sessionId, digest);
      const origin = { userId, spaceId, sessionId, deviceDigest: digest };
      const ctx = {
        run: record,
        deps: { prisma: db.prisma, events },
        workerId: lease.owner,
        fence: lease.fence,
        state: { effects: { occurrences: [] }, calendarNames: { listed: "Before" } },
        tools: {},
        trust: { receivedOutsideMessage: async () => false },
        context: { signal: signal.signal },
      } as unknown as RunContext;
      const call = { name: "list_calendars", args: { source: "device" }, finish: async () => "" };
      return runAsTenant(origin, async () => {
        const listed = calendarTool(ctx, call as unknown as ToolCall);
        const [{ id }] = await vi.waitFor(async () => {
          const rows = await pendingNativeCalendar(db.prisma, origin, botId);
          expect(rows).toHaveLength(1);
          return rows as [(typeof rows)[number]];
        });
        const target = { id, runId: record.id, threadId };
        await claimNativeCalendar(db.prisma, origin, target);
        const info = { ...calendar, name, accountName: "Phone", writable: true };
        await finishNativeCalendar({ prisma: db.prisma, events }, origin, target, {
          status: "ok",
          data: { calendars: [info] },
        });
        await listed;
        await saveTurnCheckpoint(ctx, "{}");
        return record;
      });
    };
    try {
      const records = [await list(deviceDigest, "Family"), await list(macDigest, "Work")];
      const saved = await Promise.all(records.map((record) => loadRunTurnState(system, record)));
      expect(saved.map(({ turnCheckpoint }) => JSON.parse(turnCheckpoint!).calendarNames)).toEqual([
        { listed: "Before", '["device","account","calendar"]': "Family (Phone)" },
        { listed: "Before", '["device","account","calendar"]': "Work (Phone)" },
      ]);
    } finally {
      signal.abort();
    }
  }, 20_000);

  const fix = { latitude: 45.5017, longitude: -73.5673, accuracyMeters: 35 };
  const place = { ...fix, capturedAt: "2026-12-24T03:00:00.000Z" };
  type Ask = (record: Awaited<ReturnType<typeof run>>, signal: AbortSignal) => Promise<unknown>;
  const askLocation: Ask = (record, signal) => {
    const location: LocationOperation = { action: "get_current_location", input: {} };
    return requestNativeCalendar({ prisma: db.prisma, events }, record, lease, location, signal);
  };
  const keepsNoCopy = async (digest: string, data: object = place, ask = askLocation) => {
    const deps = { prisma: db.prisma, events };
    const record = await run("user", sessionId, digest, ["location", "health"]);
    const origin = {
      userId: identity.userId,
      spaceId: identity.spaceId,
      sessionId,
      deviceDigest: digest,
    };
    const inTenant = <T>(work: () => Promise<T>) => runAsTenant(origin, work);
    const signal = new AbortController();
    const result = inTenant(() => ask(record, signal.signal));
    const settled = Promise.allSettled([result]);
    try {
      const pending = await vi.waitFor(
        async () => {
          const rows = await inTenant(() =>
            pendingNativeCalendar(db.prisma, origin, identity.botId),
          );
          const row = rows.find(({ runId }) => runId === record.id);
          expect(row).toBeDefined();
          return row!;
        },
        { timeout: 8_000 },
      );
      const target = { id: pending.id, runId: record.id, threadId: identity.threadId };
      await inTenant(() => claimNativeCalendar(db.prisma, origin, target));
      const answer = { status: "ok", data } as const;
      const handoff = {
        ...deps,
        events: {
          ...events,
          publishSpaceChange: async () => {
            const row = await system.nativeCalendarRequest.findUniqueOrThrow({
              where: { id: target.id },
            });
            expect(typeof row.result).toBe("string");
            expect(JSON.stringify(row.result)).not.toMatch(/45\.5017|48271/);
            await events.publishSpaceChange!(nativeCalendarScope(origin), "nativeCalendar");
          },
        },
      };
      expect(await inTenant(() => finishNativeCalendar(handoff, origin, target, answer))).toBe(
        true,
      );
      await expect(result).resolves.toEqual(
        ask === askLocation ? answer : { status: "ok", ...data },
      );
      expect(
        await system.nativeCalendarRequest.findUnique({ where: { id: target.id } }),
      ).toBeNull();
    } finally {
      signal.abort();
      await settled;
    }
  };
  it("keeps no copy of a Mac's location", () => keepsNoCopy(macDigest), 20_000);
  it("keeps no copy of a phone's location", () => keepsNoCopy(deviceDigest), 20_000);
  it("keeps no copy of a phone's health records", async () => {
    const days = [{ date: "2026-12-24", steps: 48271, sleepMinutes: null }];
    const persistEffectResult = vi.fn(async (_result: unknown) => true);
    const state: { readHealth?: true } = {};
    await keepsNoCopy(deviceDigest, { days }, (record, signal) => {
      const trust = { receivedOutsideMessage: async () => false };
      const deps = { prisma: db.prisma, events };
      const ctx = { deps, run: record, workerId: lease.owner, fence: lease.fence, trust };
      const call = { name: "read_phone_health", args: { days: 1 }, persistEffectResult };
      return macAppTool({ ...ctx, state, context: { signal } } as never, call as never);
    });
    expect(state.readHealth).toBe(true);
    expect(persistEffectResult).toHaveBeenCalledOnce();
    expect(JSON.stringify(persistEffectResult.mock.calls)).not.toContain("48271");
  }, 20_000);

  it("deletes a removed account's request even when its run is retained", async () => {
    const record = await run();
    const departing = await system.user.create({
      data: {
        id: randomUUID(),
        email: `departing-${randomUUID()}@example.test`,
        name: "Departing",
      },
    });
    const request = await system.nativeCalendarRequest.create({
      data: {
        id: randomUUID(),
        runId: record.id,
        spaceId: identity.spaceId,
        userId: departing.id,
        sessionId,
        deviceDigest,
        status: "pending",
        operation,
        expiresAt: new Date(0),
      },
    });
    const status = () =>
      contentEncryptionStatus(system).then(({ tables }) =>
        tables.find(({ table }) => table === "native_calendar_requests"),
      );
    const before = await status();
    expect(before?.rows).toBeGreaterThan(0);
    await system.$executeRaw`UPDATE native_calendar_requests SET result = '{"status":"denied"}'::jsonb WHERE id = ${request.id}`;
    expect(await status()).toEqual({ ...before, plaintext: before!.plaintext + 1 });
    await system.user.delete({ where: { id: departing.id } });
    expect(await system.nativeCalendarRequest.findUnique({ where: { id: request.id } })).toBeNull();
    expect(await system.run.findUnique({ where: { id: record.id } })).not.toBeNull();
  });

  it("refuses an expired, shared, or stopped run's request", async () => {
    const record = await run();
    const origin = { userId: identity.userId, spaceId: identity.spaceId, sessionId, deviceDigest };
    const target = { id: randomUUID(), runId: record.id, threadId: identity.threadId };
    const tryClaim = () =>
      runAsTenant(origin, () => claimNativeCalendar(db.prisma, origin, target));
    await system.nativeCalendarRequest.create({
      data: {
        ...origin,
        id: target.id,
        runId: record.id,
        status: "pending",
        operation,
        expiresAt: new Date(0),
      },
    });
    expect(await tryClaim()).toBeNull();
    await pruneExpiredNativeCalendarRequests(db.prisma, new Date());
    expect(
      await system.nativeCalendarRequest.findUnique({ where: { id: target.id } }),
    ).not.toBeNull();
    await system.nativeCalendarRequest.update({
      where: { id: target.id },
      data: { expiresAt: new Date(Date.now() + 60_000) },
    });
    const space = await system.space.findUniqueOrThrow({ where: { id: identity.spaceId } });
    const peer = await system.user.create({
      data: { id: randomUUID(), email: `peer-${randomUUID()}@example.test`, name: "Peer" },
    });
    try {
      await system.member.create({
        data: {
          id: randomUUID(),
          organizationId: space.organizationId,
          userId: peer.id,
          role: "member",
          createdAt: new Date(),
        },
      });
      expect(await tryClaim()).toBeNull();
    } finally {
      await system.user.delete({ where: { id: peer.id } });
    }
    await system.run.update({ where: { id: record.id }, data: { status: "cancelled" } });
    expect(await tryClaim()).toBeNull();
    await pruneExpiredNativeCalendarRequests(db.prisma, new Date());
    expect(
      await system.nativeCalendarRequest.findUnique({ where: { id: target.id } }),
    ).not.toBeNull();
    await pruneExpiredNativeCalendarRequests(db.prisma, new Date(Date.now() + 60_000));
    expect(await system.nativeCalendarRequest.findUnique({ where: { id: target.id } })).toBeNull();
  });
});
