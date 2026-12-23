import type { ClockOperation } from "@rakazo/contracts";
import { NativeDeviceResults } from "@rakazo/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { describeDevice, prepareDeviceRequest } from "../personal-calendar/device-requests";
import { runDeviceClock } from "./device-clock";

const native = vi.hoisted(() => ({
  clock: { setAlarm: vi.fn(), startTimer: vi.fn(), show: vi.fn() } as Record<
    "setAlarm" | "startTimer" | "show",
    ReturnType<typeof vi.fn>
  > | null,
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => native.clock }));

const clock = native.clock!;
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  native.clock = clock;
});

const timer: ClockOperation = { action: "start_phone_timer", input: { seconds: 1200 } };
type Alarm = Extract<ClockOperation, { action: "set_phone_alarm" }>["input"];
const alarm = (input: Alarm) => runDeviceClock({ action: "set_phone_alarm", input });
/** The phone's own wall clock, whatever zone it is in. Wednesday 23 December 2026. */
const phoneTime = (hour: number, minute = 0) =>
  vi.useFakeTimers({ now: new Date(2026, 11, 23, hour, minute) });

it("says which day the alarm first rings on the phone's clock", async () => {
  clock.setAlarm.mockResolvedValue("sent");
  for (const [now, when, [ringsAt, day], days] of [
    [6, { date: "2026-12-23" }, ["2026-12-23T07:00", "today"], []],
    // Exactly at that minute it has already passed, as in the clock app.
    [7, { date: "2026-12-24" }, ["2026-12-24T07:00", "tomorrow"], []],
    [22, { date: "2026-12-24" }, ["2026-12-24T07:00", "tomorrow"], []],
    [22, { repeat: ["sunday", "saturday"] }, ["2026-12-26T07:00", "saturday"], [1, 7]],
    [22, { repeat: ["wednesday"] }, ["2026-12-30T07:00", "wednesday"], [4]],
  ] satisfies [number, Omit<Alarm, "time">, [string, string], number[]][]) {
    phoneTime(now);
    const result = await alarm({ time: "07:00", ...when, label: "Up" });
    expect(result).toMatchObject({ status: "ok", data: { ringsAt, day } });
    if (result.status === "ok") NativeDeviceResults.set_phone_alarm.parse(result.data);
    expect(clock.setAlarm).toHaveBeenLastCalledWith(7, 0, days, "Up");
  }
});

it("says when the alarm really rings on a day daylight saving skips its time", async () => {
  vi.stubEnv("TZ", "America/New_York");
  clock.setAlarm.mockResolvedValue("sent");
  vi.useFakeTimers({ now: new Date(2027, 2, 14, 0, 0) });
  const data = { ringsAt: "2027-03-14T03:30", day: "today", timeZone: "America/New_York" };
  expect(await alarm({ time: "02:30" })).toEqual({ status: "ok", data });
});

it("sets nothing for a day the clock app cannot ring on, and says when it is on the phone", async () => {
  phoneTime(6, 5);
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  for (const date of ["2026-12-24", "2026-12-26", "2026-12-22"])
    expect(await alarm({ time: "07:00", date })).toEqual({
      status: "unsupported",
      detail: `2026-12-23T06:05 ${timeZone}`,
    });
  expect(clock.setAlarm).not.toHaveBeenCalled();
});

it("reports a phone that opened nothing, and never answers for a lost result", async () => {
  clock.startTimer.mockResolvedValueOnce("sent");
  expect(await runDeviceClock(timer)).toEqual({ status: "ok", data: { seconds: 1200 } });
  expect(clock.startTimer).toHaveBeenCalledWith(1200, null);
  clock.startTimer.mockResolvedValueOnce("missing");
  expect(await runDeviceClock(timer)).toEqual({ status: "denied" });
  clock.show.mockResolvedValueOnce("hidden");
  expect(await runDeviceClock({ action: "open_phone_clock", input: { tab: "timers" } })).toEqual({
    status: "unavailable",
  });
  clock.startTimer.mockRejectedValueOnce(new Error("lost"));
  await expect(runDeviceClock(timer)).rejects.toThrow("lost");
  native.clock = null;
  expect(await runDeviceClock(timer)).toEqual({ status: "unavailable" });
});

it("offers the clock only from an open app whose build has it", () => {
  const build = { RakazoClock: {} };
  const key = { nativeCalendarDeviceKey: "phone" };
  expect(describeDevice("phone", "active", build)).toEqual({ ...key, nativeDeviceApps: ["clock"] });
  expect(describeDevice("phone", "active", {})).toEqual(key);
  expect(describeDevice("phone", "background", build)).toBeUndefined();
  expect(describeDevice(undefined, "active", build)).toBeUndefined();
});

it("opens the clock for a request only once it is claimed", async () => {
  clock.startTimer.mockResolvedValue("sent");
  const prepared = await prepareDeviceRequest(timer, () => true);
  expect(clock.startTimer).not.toHaveBeenCalled();
  if (!prepared || !("perform" in prepared)) throw new Error("The clock request was not taken.");
  expect(await prepared.perform()).toEqual({ status: "ok", data: { seconds: 1200 } });
  expect(
    await prepareDeviceRequest({ action: "search_notes", input: { query: "a" } }, () => true),
  ).toBeUndefined();
});
