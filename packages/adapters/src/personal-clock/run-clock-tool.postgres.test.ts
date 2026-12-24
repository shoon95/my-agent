import { randomUUID } from "node:crypto";
import type { CalendarResponse, ClockOperation } from "@rakazo/contracts";
import { serveNativeRequests } from "@rakazo/core";
import {
  asSystem,
  createDb,
  createThreadEvents,
  createThreadMessage,
  provisionMessagingIdentity,
  RunHistoryWriteError,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { calendarWriteKey } from "../personal-calendar/calendar-write-key.js";
import {
  claimNativeCalendar,
  deviceAppsAvailable,
  finishNativeCalendar,
  nativeCalendarDeviceDigest,
  pendingNativeCalendar,
} from "../personal-calendar/native-calendar.js";
import { recoverNativeWrite } from "../personal-calendar/recover-native-write.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { clockTool } from "./run-clock-tool.js";

const url = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;

describe.skipIf(!url)("phone clock", () => {
  const timer: ClockOperation = { action: "start_phone_timer", input: { seconds: 1200 } };
  const deviceDigest = nativeCalendarDeviceDigest("phone");
  let db: ReturnType<typeof createDb>;
  let system: ReturnType<typeof asSystem<typeof db.prisma>>;
  let events: ReturnType<typeof createThreadEvents>;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  const sessionId = randomUUID();
  const session = () => {
    const { userId, spaceId } = identity;
    return { userId, spaceId, sessionId, deviceDigest };
  };
  const opensNothing = async () => ({ status: "unavailable" as const });
  const setsTimer = async () => ({ status: "ok" as const, data: { seconds: 1200 } });

  beforeAll(async () => {
    db = createDb(url as string);
    system = asSystem(db.prisma);
    events = createThreadEvents(db.prisma, new InMemoryRealtimeFanout());
    const { userId, spaceId, botId, threadId } = await provisionMessagingIdentity(system, {
      provider: "email",
      address: `clock-${randomUUID()}@example.test`,
    });
    identity = { userId, spaceId, botId, threadId };
    const expiresAt = new Date(Date.now() + 600_000);
    await system.session.create({
      data: { id: sessionId, userId, token: randomUUID(), expiresAt },
    });
  });
  afterAll(async () => {
    if (identity) await system.user.delete({ where: { id: identity.userId } });
    if (db) await db.pool.end();
  });

  type Sent = Partial<Parameters<typeof createThreadMessage>[1]>;
  const message = (sent: Sent) =>
    createThreadMessage(system, {
      threadId: identity.threadId,
      role: "user",
      authorUserId: identity.userId,
      blocks: [{ kind: "text", text: "20 minute timer" }],
      nativeCalendarSessionId: sessionId,
      nativeCalendarDeviceDigest: deviceDigest,
      ...sent,
    });

  async function start(
    nativeDeviceApps?: string[],
    { trigger = "user", ...sent }: Sent & { trigger?: string } = {},
  ) {
    const source = await message({ nativeDeviceApps, ...sent });
    const task = await system.task.create({
      data: { ...identity, prompt: "20 minute timer", status: "running" },
    });
    const run = await system.run.create({
      data: {
        ...identity,
        sourceMessageId: source.id,
        taskId: task.id,
        trigger,
        status: "running",
        leaseOwner: "worker",
        leaseFence: 1,
        leaseExpiresAt: new Date(Date.now() + 600_000),
      },
    });
    const trust = { receivedOutsideMessage: async () => false };
    const deps = { prisma: db.prisma, events };
    const context = { signal: new AbortController().signal };
    const ctx = { deps, run, workerId: "worker", trust, context } as unknown as RunContext;
    const finish = async (value: unknown) => value;
    const call = ({ action, input }: ClockOperation) =>
      ({ name: action, args: input, effectKey: randomUUID(), finish }) as unknown as ToolCall;
    return {
      run,
      hearOutsider: () => {
        trust.receivedOutsideMessage = async () => true;
      },
      /** The owner writes into this run from another device, or from this app after a restart. */
      steer: async () => {
        const { id: messageId } = await message({ nativeCalendarDeviceDigest: "other" });
        const { userId, botId } = identity;
        await system.steeringMessage.create({
          data: { messageId, userId, botId, runId: run.id, claimedAt: new Date() },
        });
      },
      offered: () => runAsTenant(identity, () => deviceAppsAvailable(db.prisma, run, source)),
      /** `meanwhile` runs after the call has looked for an earlier request. */
      ask: (operation: ClockOperation, meanwhile?: () => Promise<unknown>) => {
        const receivedOutsideMessage = async () => {
          await meanwhile?.();
          return trust.receivedOutsideMessage();
        };
        const own = { ...ctx, fence: run.leaseFence, trust: { receivedOutsideMessage } };
        return runAsTenant(identity, () => clockTool(own as never, call(operation)));
      },
      recover: () => runAsTenant(identity, () => recoverNativeWrite(ctx, call(timer))),
      /** The timer's request as an earlier attempt left it. */
      leave: (status: string, expiresInMs: number, store = system) =>
        store.nativeCalendarRequest.create({
          data: {
            id: calendarWriteKey(run.id, timer),
            runId: run.id,
            ...session(),
            operation: timer,
            status,
            expiresAt: new Date(Date.now() + expiresInMs),
          },
        }),
      rows: () => system.nativeCalendarRequest.count({ where: { runId: run.id } }),
    };
  }

  async function whilePhoneAnswers<T>(
    asked: Promise<T>,
    perform: () => Promise<CalendarResponse>,
  ): Promise<T> {
    let settled = false;
    void asked.finally(() => (settled = true)).catch(() => undefined);
    const deps = { prisma: db.prisma, events };
    // The app reads its requests once on every reconnect.
    const answered = async () => {
      await runAsTenant(identity, () =>
        serveNativeRequests({
          deviceKey: "phone",
          current: () => true,
          pending: () => pendingNativeCalendar(db.prisma, session(), identity.botId),
          prepare: async () => ({ perform }),
          claim: (ids) => claimNativeCalendar(db.prisma, session(), ids),
          report: ({ response, ...ids }) => finishNativeCalendar(deps, session(), ids, response),
          failed: () => undefined,
        }),
      );
      return settled;
    };
    await vi.waitUntil(answered, { timeout: 8_000 });
    return asked;
  }

  it("starts one timer however often the bot asks or the app reconnects", async () => {
    const chat = await start(["clock"]);
    const clock = vi.fn(setsTimer);
    const sent = await whilePhoneAnswers(chat.ask(timer), clock);
    expect(sent).toMatchObject({ status: "sent_to_clock_app", seconds: 1200 });
    expect(JSON.stringify(sent)).toContain("does not report whether it was saved");
    expect(await whilePhoneAnswers(chat.ask(timer), clock)).toMatchObject({
      status: "already_sent",
      seconds: 1200,
      note: expect.stringContaining("sent nothing new"),
    });
    expect(await chat.recover()).toEqual(sent);
    expect(clock).toHaveBeenCalledTimes(1);
  });

  it("answers from the first request once another device or an outsider joins the run", async () => {
    const chat = await start(["clock"], { trigger: "follow_up" });
    const clock = vi.fn(setsTimer);
    const sent = await whilePhoneAnswers(chat.ask(timer), clock);
    const longer: ClockOperation = { ...timer, input: { seconds: 1800 } };
    for (const join of [chat.hearOutsider, chat.steer]) {
      await join();
      expect(await chat.ask(timer)).toMatchObject({ status: "already_sent", seconds: 1200 });
      expect(await chat.ask(longer)).toMatchObject({ status: "unavailable" });
    }
    expect(await chat.recover()).toEqual(sent);
    expect(await chat.rows()).toBe(1);
  });

  it("never sends again or claims success once the phone's answer is lost", async () => {
    const chat = await start(["clock"]);
    await chat.leave("claimed", 300);
    const clock = vi.fn(setsTimer);
    for (let i = 0; i < 2; i += 1) {
      expect(await whilePhoneAnswers(chat.ask(timer), clock)).toMatchObject({
        status: "uncertain",
        error: expect.stringContaining("Do not send it again"),
      });
      // The app was restarted, so the owner's next message comes from a new device key.
      await chat.steer();
    }
    expect(clock).not.toHaveBeenCalled();
  });

  it("can be asked again after the phone set nothing", async () => {
    const chat = await start(["clock"], { trigger: "follow_up" });
    expect(await chat.offered()).toEqual(["clock"]);
    expect(await whilePhoneAnswers(chat.ask(timer), opensNothing)).toMatchObject({
      status: "unavailable",
      error: expect.stringContaining("Nothing was set"),
    });
    const missed = await start(["clock"]);
    await missed.leave("pending", -1);
    for (const { ask } of [chat, missed])
      expect(await whilePhoneAnswers(ask(timer), setsTimer)).toMatchObject({
        status: "sent_to_clock_app",
      });
  });

  it.each([
    ["late", "already_sent"],
    ["late", "uncertain"],
    ["replaced", "already_sent"],
  ])("keeps what was set behind a %s worker's back: %s", async (kind, status) => {
    const { run, ask } = await start(["clock"]);
    await whilePhoneAnswers(ask(timer), opensNothing);
    const clock = vi.fn(
      status === "uncertain" ? () => Promise.reject(new Error("lost")) : setsTimer,
    );
    // It has read that failure when another call sets the timer.
    const slow = ask(timer, async () => {
      run.leaseFence = kind === "late" ? 1 : 2;
      await system.run.update({ where: { id: run.id }, data: { leaseFence: run.leaseFence } });
      await whilePhoneAnswers(ask(timer), clock);
    });
    if (kind === "late") expect(await whilePhoneAnswers(slow, clock)).toMatchObject({ status });
    else await expect(slow).rejects.toThrow(RunHistoryWriteError);
    expect(await whilePhoneAnswers(ask(timer), clock)).toMatchObject({ status });
    expect(clock).toHaveBeenCalledTimes(1);
  });

  it.each(["waiting", "made", "taken"])("joins a request %s as it asks", async (kind) => {
    const chat = await start(["clock"]);
    if (kind !== "made") await chat.leave("pending", kind === "taken" ? -1 : 9_000);
    let asked = Promise.resolve<unknown>(undefined);
    await system.$transaction(async (tx) => {
      if (kind === "made") await chat.leave("pending", 9_000, tx as typeof system);
      const where = { runId: chat.run.id };
      const data = { status: "claimed", expiresAt: new Date(Date.now() + 900) };
      if (kind === "taken") await tx.nativeCalendarRequest.updateMany({ where, data });
      asked = chat.ask(timer);
      await new Promise((done) => setTimeout(done, 300));
    });
    const status = kind === "taken" ? "uncertain" : "already_sent";
    expect(await whilePhoneAnswers(asked, setsTimer)).toMatchObject({ status });
  });

  it("asks only a phone whose app said it can answer for the clock", async () => {
    // Neither an app from a newer build nor one only a Mac has is taken from a phone's list.
    const phone = await start([
      "clock",
      "location",
      "contacts",
      "health",
      "notes",
      "from-a-newer-app",
    ]);
    expect(await phone.offered()).toEqual(["clock", "location", "contacts", "health"]);
    const digest = nativeCalendarDeviceDigest("mac-v1:test");
    for (const chat of [
      await start(),
      await start(["health"]),
      await start(["clock"], { nativeCalendarDeviceDigest: digest }),
      await start(["clock"], { trigger: "messaging" }),
      await start(["clock"], { trigger: "webhook" }),
      await start(["clock"], { trigger: "follow_up", authorUserId: undefined }),
    ]) {
      expect(await chat.offered()).not.toContain("clock");
      expect(await chat.ask(timer)).toMatchObject({ status: "unavailable" });
      expect(await chat.rows()).toBe(0);
    }
  });
});
