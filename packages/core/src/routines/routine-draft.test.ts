import { describe, expect, it } from "vitest";
import {
  defaultRoutineEndDay,
  draftFromRoutine,
  formatRoutineEnd,
  mergeWatchEdit,
  routineCanToggle,
  routineComputerUpdate,
  routineCopy,
  routineEndUpdate,
  routineNeedsOneShotArm,
} from "./routine-draft.js";

describe("routineComputerUpdate", () => {
  const on = { useComputer: true, name: "Backups", prompt: "Check the backups" };
  const next = (changes: Partial<Parameters<typeof routineComputerUpdate>[1]> = {}) => ({
    useComputer: undefined,
    name: on.name,
    prompt: on.prompt,
    eventTriggered: false,
    ...changes,
  });

  it("approves again the prompt shown when a save edits the prompt or name while it is on", () => {
    expect(routineComputerUpdate(on, next({ prompt: "Check the backups twice" }))).toEqual({
      useComputer: true,
      prompt: "Check the backups twice",
    });
    expect(routineComputerUpdate(on, next({ name: "Nightly" }))).toEqual({
      useComputer: true,
      prompt: on.prompt,
    });
    expect(routineComputerUpdate(on, next({ useComputer: true }))).toEqual({});
    // Off, an edit is only an edit.
    expect(
      routineComputerUpdate({ ...on, useComputer: false }, next({ prompt: "Something else" })),
    ).toEqual({});
  });

  it("sends a flip, with the prompt shown when turning it on", () => {
    expect(
      routineComputerUpdate({ ...on, useComputer: false }, next({ useComputer: true })),
    ).toEqual({ useComputer: true, prompt: on.prompt });
    expect(routineComputerUpdate(on, next({ useComputer: false, prompt: "Other" }))).toEqual({
      useComputer: false,
    });
  });

  it("sends nothing where the server would refuse it or never offered it", () => {
    expect(routineComputerUpdate(on, next({ prompt: "Other", eventTriggered: true }))).toEqual({});
    expect(
      routineComputerUpdate({ ...on, useComputer: undefined }, next({ useComputer: true })),
    ).toEqual({});
  });
});

describe("one-time routines that ran", () => {
  const at = "2026-10-02T09:00:00.000Z";
  const once = { active: false, crons: ["@once"], nextRunAt: null, lastRunAt: null, onceAt: null };

  it.each([
    ["never ran", {}, false],
    ["ran, its time unknown", { lastRunAt: at }, true],
    ["ran at its time", { onceAt: at, lastRunAt: "2026-10-02T09:00:02.000Z" }, true],
    ["ran a moment early", { onceAt: at, lastRunAt: "2026-10-02T08:59:59.000Z" }, true],
    ["ran before the time it is set for", { onceAt: at, lastRunAt: "2026-10-01T09:00:00Z" }, false],
  ])("tells one that %s", (_name, state: Partial<Record<"onceAt" | "lastRunAt", string>>, ran) => {
    const routine = { ...once, ...state };
    expect(routineCanToggle(routine)).toBe(!ran);
    expect(routineNeedsOneShotArm(routine, routine.crons)).toBe(!ran);
    // The server asks with dates.
    const date = (value: string | null) => value && new Date(value);
    const row = { ...routine, onceAt: date(routine.onceAt), lastRunAt: date(routine.lastRunAt) };
    expect(routineCanToggle(row)).toBe(!ran);
  });

  it("always leaves a switch on one that is on, repeats or has a time ahead", () => {
    expect(routineCanToggle({ ...once, active: true, lastRunAt: at })).toBe(true);
    expect(routineCanToggle({ ...once, crons: ["0 9 * * *"], lastRunAt: at })).toBe(true);
    expect(routineCanToggle({ ...once, nextRunAt: at, editable: false })).toBe(true);
  });
});

describe("routine end in an editor", () => {
  const routine = {
    name: "Deals",
    prompt: "Check the deals",
    crons: ["0 9 * * *"],
    emailSenders: null,
    active: true,
    timezone: "America/New_York",
    endsAt: "2026-11-30T23:00:00.000Z",
  };

  it("opens on the day the end falls on in the routine's timezone", () => {
    expect(draftFromRoutine(routine).endsOn).toBe("2026-11-30");
  });

  it("keeps a time a bot set, on the same day or a new one", () => {
    expect(routineEndUpdate(routine, "2026-11-30", true)).toEqual({});
    expect(routineEndUpdate(routine, "2026-12-02", true)).toEqual({
      endsAt: "2026-12-02T23:00:00.000Z",
    });
  });

  it("ends a newly picked day at its last moment", () => {
    expect(routineEndUpdate({ ...routine, endsAt: null }, "2026-12-02", true)).toEqual({
      endsAt: "2026-12-03T04:59:59.999Z",
    });
  });

  it("clears the end when the day is cleared or nothing repeats", () => {
    expect(routineEndUpdate(routine, "", true)).toEqual({ endsAt: null });
    expect(routineEndUpdate(routine, "2026-11-30", false)).toEqual({ endsAt: null });
    expect(routineEndUpdate({ ...routine, endsAt: null }, "", true)).toEqual({});
  });

  it("copies an end still ahead and drops one that has passed", () => {
    const now = Date.parse("2026-11-29T00:00:00.000Z");
    expect(routineCopy(routine, "Deals (copy)", now)?.endsAt).toBe(routine.endsAt);
    expect(
      routineCopy(routine, "Deals (copy)", Date.parse("2026-12-01T00:00:00.000Z")),
    ).toMatchObject({ endsAt: null, active: false });
  });

  it("drops creator-only inbound triggers when copying another member's routine", () => {
    const shared = {
      ...routine,
      editable: false,
      webhookEnabled: true,
      githubEnabled: true,
      emailSenders: "owner" as const,
      messageProvider: "slack",
    };
    expect(
      routineCopy(shared, "Deals (copy)", Date.parse("2026-11-29T00:00:00.000Z")),
    ).toMatchObject({
      name: "Deals (copy)",
      active: false,
      crons: routine.crons,
      webhookEnabled: false,
      githubEnabled: false,
      emailSenders: null,
      messageProvider: "slack",
    });
    expect(
      routineCopy(
        { ...shared, editable: false, canUseInboundTriggers: true },
        "Deals (copy)",
        Date.parse("2026-11-29T00:00:00.000Z"),
      ),
    ).toMatchObject({
      webhookEnabled: true,
      githubEnabled: true,
      emailSenders: "owner",
    });
    expect(
      routineCopy(
        { ...shared, editable: true, canUseInboundTriggers: false },
        "Deals (copy)",
        Date.parse("2026-11-29T00:00:00.000Z"),
      ),
    ).toMatchObject({
      webhookEnabled: false,
      githubEnabled: false,
      emailSenders: null,
    });
    expect(
      routineCopy(
        { ...shared, editable: true },
        "Deals (copy)",
        Date.parse("2026-11-29T00:00:00.000Z"),
      ),
    ).toMatchObject({
      webhookEnabled: true,
      githubEnabled: true,
      emailSenders: "owner",
    });
  });

  it("suggests a week ahead, or the next run when that comes later", () => {
    const now = new Date("2026-11-23T12:00:00.000Z");
    expect(defaultRoutineEndDay(["0 9 * * *"], "UTC", now)).toBe("2026-11-30");
    expect(defaultRoutineEndDay(["0 9 15 * *"], "UTC", now)).toBe("2026-12-15");
  });

  it("names the time only when the routine ends before its day is over", () => {
    const year = new Date().getUTCFullYear();
    expect(formatRoutineEnd(`${year}-06-30T23:59:59.999Z`, "UTC", "en-US")).toBe("Jun 30");
    expect(formatRoutineEnd(`${year}-06-30T18:00:00.000Z`, "UTC", "en-US")).toMatch(
      /^Jun 30, 6:00\sPM$/,
    );
  });
});

describe("mergeWatchEdit", () => {
  const price = (amount: number) => ({ amount, currency: "krw" as const });
  const cup = { kind: "restock" as const, url: "https://shop.example.test/cup" };
  const shown = { ...cup, maxPrice: price(50_000), everyMinutes: 15, loud: false };
  const next = { ...shown, maxPrice: price(45_000) };

  it("saves only what the edit changed over the watch as it is now", () => {
    const now = { ...shown, everyMinutes: 60, loud: true };
    expect(mergeWatchEdit(shown, now, next)).toEqual({ ...now, maxPrice: price(45_000) });
    const sooner = { ...next, everyMinutes: 30 };
    expect(mergeWatchEdit(shown, now, sooner)).toEqual({ ...sooner, loud: true });
    // Cleared fields go too: null says there is no price, and a page needs no variant.
    const variant = { ...shown, variant: "Blue" };
    const cleared = { ...shown, maxPrice: null };
    expect(mergeWatchEdit(variant, variant, cleared)).toStrictEqual(cleared);
    // A retry finds its own price there when only the first answer was lost.
    expect(mergeWatchEdit(shown, next, next)).toEqual(next);
  });

  it("leaves out what another screen took out, also a field this app does not know", () => {
    const had = { ...shown, args: { limit: 1 }, later: 1 };
    expect(mergeWatchEdit(had, shown, { ...had, maxPrice: price(45_000) })).toStrictEqual(next);
  });

  it.each([
    ["page", { ...shown, url: "https://shop.example.test/mug" }],
    ["variant", { ...shown, variant: "Blue" }],
    ["price", { ...shown, maxPrice: price(40_000) }],
    ["price's currency", { ...shown, maxPrice: { ...price(50_000), currency: "usd" as const } }],
    ["price, gone", { ...shown, maxPrice: undefined }],
    ["whole watch, gone", null],
  ])("saves nothing over another %s", (_, now) => {
    expect(mergeWatchEdit(shown, now, next)).toBeNull();
  });
});
