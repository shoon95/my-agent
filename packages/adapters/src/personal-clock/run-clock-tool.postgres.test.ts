import { randomUUID } from "node:crypto";
import type { CalendarResponse, ClockOperation } from "@rakazo/contracts";
import { serveNativeRequests } from "@rakazo/core";
import {
  asSystem,
  createDb,
  createThreadEvents,
  createThreadMessage,
  provisionMessagingIdentity,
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

  const message = (sent: { nativeDeviceApps?: string[]; digest?: string; anonymous?: boolean }) =>
    createThreadMessage(system, {
      threadId: identity.threadId,
      role: "user",
      authorUserId: sent.anonymous ? undefined : identity.userId,
      blocks: [{ kind: "text", text: "20 minute timer" }],
      nativeCalendarSessionId: sessionId,
      nativeCalendarDeviceDigest: sent.digest ?? deviceDigest,
      nativeDeviceApps: sent.nativeDeviceApps,
    });

  async function start(
    nativeDeviceApps?: string[],
    { trigger = "user", ...sent }: { trigger?: string; digest?: string; anonymous?: boolean } = {},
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
    const ctx = {
      deps: { prisma: db.prisma, events },
      run,
      workerId: "worker",
      fence: 1,
      trust,
      context: { signal: new AbortController().signal },
    } as unknown as RunContext;
    const call = ({ action, input }: ClockOperation) =>
      ({
        name: action,
        args: input,
        effectKey: randomUUID(),
        finish: async (value: unknown) => value,
      }) as unknown as ToolCall;
    return {
      run,
      hearOutsider: () => {
        trust.receivedOutsideMessage = async () => true;
      },
      /** The owner writes into this run from another device, or from this app after a restart. */
      steer: async () => {
        const { id: messageId } = await message({ digest: nativeCalendarDeviceDigest("other") });
        const { userId, botId } = identity;
        await system.steeringMessage.create({
          data: { messageId, userId, botId, runId: run.id, claimedAt: new Date() },
        });
      },
      offered: async () =>
        runAsTenant(identity, async () =>
          deviceAppsAvailable(
            db.prisma,
            run,
            await db.prisma.message.findUnique({ where: { id: source.id } }),
          ),
        ),
      ask: (operation: ClockOperation) =>
        runAsTenant(identity, () => clockTool(ctx, call(operation))),
      recover: () => runAsTenant(identity, () => recoverNativeWrite(ctx, call(timer))),
      /** The timer's request as an earlier attempt left it. */
      leave: (status: "pending" | "claimed", expiresInMs: number) =>
        system.nativeCalendarRequest.create({
          data: {
            id: calendarWriteKey(run.id, timer),
            runId: run.id,
            userId: identity.userId,
            spaceId: identity.spaceId,
            sessionId,
            deviceDigest,
            operation: timer,
            status,
            expiresAt: new Date(Date.now() + expiresInMs),
          },
        }),
      rows: () => system.nativeCalendarRequest.count({ where: { runId: run.id } }),
    };
  }

  /** The app reading its requests once, as it does on every reconnect. */
  async function visit(perform: () => Promise<CalendarResponse>) {
    const { userId, spaceId, botId } = identity;
    const session = { userId, spaceId, sessionId, deviceDigest };
    const deps = { prisma: db.prisma, events };
    await runAsTenant(identity, () =>
      serveNativeRequests({
        deviceKey: "phone",
        current: () => true,
        pending: () => pendingNativeCalendar(db.prisma, session, botId),
        prepare: async () => ({ perform }),
        claim: (ids) => claimNativeCalendar(db.prisma, session, ids),
        report: ({ response, ...ids }) => finishNativeCalendar(deps, session, ids, response),
        failed: () => undefined,
      }),
    );
  }

  async function whilePhoneAnswers<T>(
    asked: Promise<T>,
    perform: () => Promise<CalendarResponse>,
  ): Promise<T> {
    let settled = false;
    void asked.finally(() => (settled = true)).catch(() => undefined);
    const answered = async () => {
      await visit(perform);
      return settled;
    };
    await vi.waitUntil(answered, { timeout: 8_000 });
    return asked;
  }

  it("starts one timer however often the bot asks or the app reconnects", async () => {
    const chat = await start(["clock"]);
    const clock = vi.fn(async () => ({ status: "ok" as const, data: { seconds: 1200 } }));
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

    const tea: ClockOperation = { ...timer, input: { seconds: 1200, label: "Tea" } };
    const both = (await whilePhoneAnswers(Promise.all([chat.ask(tea), chat.ask(tea)]), clock)) as {
      status: string;
    }[];
    expect(both.map(({ status }) => status).sort()).toEqual(["already_sent", "sent_to_clock_app"]);
    expect(clock).toHaveBeenCalledTimes(2);
  });

  it("answers from the first request once another device or an outsider joins the run", async () => {
    const chat = await start(["clock"]);
    const clock = vi.fn(async () => ({ status: "ok" as const, data: { seconds: 1200 } }));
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
    const clock = vi.fn(async () => ({ status: "ok" as const, data: { seconds: 1200 } }));
    for (let i = 0; i < 2; i += 1) {
      expect(await whilePhoneAnswers(chat.ask(timer), clock)).toMatchObject({
        status: "uncertain",
        error: expect.stringContaining("Do not send it again"),
      });
      // The app was restarted, so the owner's next message comes from a new device key.
      await chat.steer();
    }
    expect(clock).not.toHaveBeenCalled();

    const other = await start(["clock"]);
    const broken = vi.fn().mockRejectedValue(new Error("lost"));
    for (let i = 0; i < 2; i += 1)
      expect(await whilePhoneAnswers(other.ask(timer), broken)).toMatchObject({
        status: "uncertain",
      });
    expect(broken).toHaveBeenCalledTimes(1);
  });

  it("can be asked again after the phone set nothing", async () => {
    const chat = await start(["clock"], { trigger: "follow_up" });
    const hidden = async () => ({ status: "unavailable" as const });
    expect(await whilePhoneAnswers(chat.ask(timer), hidden)).toMatchObject({
      status: "unavailable",
      error: expect.stringContaining("Nothing was set"),
    });
    const missed = await start(["clock"]);
    await missed.leave("pending", -1);
    const clock = async () => ({ status: "ok" as const, data: { seconds: 1200 } });
    for (const { ask } of [chat, missed])
      expect(await whilePhoneAnswers(ask(timer), clock)).toMatchObject({
        status: "sent_to_clock_app",
      });
  });

  it("asks only a phone whose app said it can answer for the clock", async () => {
    // Neither an app from a newer build nor one only a Mac has is taken from a phone's list.
    const phone = await start(["clock", "notes", "from-a-newer-app"]);
    expect(await phone.offered()).toEqual(["clock"]);
    const digest = nativeCalendarDeviceDigest("mac-v1:test");
    for (const chat of [
      await start(),
      await start(["health"]),
      await start(["clock"], { digest }),
      await start(["clock"], { trigger: "messaging" }),
      await start(["clock"], { trigger: "webhook" }),
      await start(["clock"], { trigger: "follow_up", anonymous: true }),
    ]) {
      expect(await chat.offered()).not.toContain("clock");
      expect(await chat.ask(timer)).toMatchObject({ status: "unavailable" });
      expect(await chat.rows()).toBe(0);
    }
  });
});
