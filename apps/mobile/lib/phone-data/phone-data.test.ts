import type { NativeDeviceOperation } from "@rakazo/contracts";
import { NativeDeviceResults } from "@rakazo/contracts";
import { serveNativeRequests } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { beforeEach, expect, it, vi } from "vitest";
import { describeDevice } from "../personal-calendar/device-requests";

const native = vi.hoisted(() => ({
  phone: {
    allowed: vi.fn(),
    location: vi.fn(),
    contacts: vi.fn(),
    healthDays: vi.fn(),
  } as Record<"allowed" | "location" | "contacts" | "healthDays", ReturnType<typeof vi.fn>> | null,
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => native.phone }));

const phone = native.phone!;
const here: NativeDeviceOperation = { action: "get_current_location", input: {} };
const jimin: NativeDeviceOperation = { action: "search_contacts", input: { query: "Jimin" } };
const twoDays: NativeDeviceOperation = { action: "read_phone_health", input: { days: 2 } };

/** Starts the app, which remembers what it asked only while it runs. */
async function startApp() {
  vi.resetModules();
  const { prepareDeviceRequest } = await import("../personal-calendar/device-requests");
  return async (operation: NativeDeviceOperation, active = true) => {
    const prepared = await prepareDeviceRequest(operation, () => active);
    return prepared && "perform" in prepared ? prepared.perform() : prepared;
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  native.phone = phone;
  phone.allowed.mockResolvedValue(true);
});

it("shares a rounded place and when the phone was there", async () => {
  const answer = await startApp();
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 24, 3));
  const place = { latitude: 37.123456, longitude: 127.98765, accuracyMeters: 18.5 };
  phone.location.mockResolvedValue({ status: "found", ...place, ageMs: 90_400 });
  const data = { latitude: 37.123, longitude: 127.988, accuracyMeters: 18.5, ageSeconds: 90 };
  const shared = { ...data, capturedAt: "2026-12-24T02:58:29.600Z" };
  expect(await answer(here)).toEqual({ status: "ok", data: shared });
  expect(NativeDeviceResults.get_current_location.parse(shared)).toEqual(shared);
  expect(phone.allowed).toHaveBeenCalledWith("location", true);
});

it("tells location turned off from a phone that cannot find itself", async () => {
  const answer = await startApp();
  phone.location.mockResolvedValueOnce({ status: "off" });
  expect(await answer(here)).toEqual({ status: "unavailable", detail: "location_off" });
  phone.location.mockResolvedValueOnce({ status: "unknown" });
  expect(await answer(here)).toEqual({ status: "unavailable", detail: "no_location" });
});

it("shows each Android prompt once, and sees when the owner allows it in Settings", async () => {
  const answer = await startApp();
  phone.allowed.mockResolvedValue(false);
  const refused = { status: "denied", detail: "location_refused" };
  expect(await answer(here)).toEqual(refused);
  expect(await answer(here)).toEqual(refused);
  expect(await answer(jimin)).toEqual({ status: "denied", detail: "contacts_refused" });
  expect(phone.allowed.mock.calls).toEqual([
    ["location", true],
    ["location", false],
    ["contacts", true],
  ]);
  expect(phone.location).not.toHaveBeenCalled();
  phone.allowed.mockResolvedValue(true);
  phone.contacts.mockResolvedValue([]);
  expect(await answer(jimin)).toEqual({ status: "ok", data: { contacts: [], truncated: false } });
  expect(phone.allowed).toHaveBeenLastCalledWith("contacts", false);
});

it("asks nothing and reads nothing while the chat is off the screen", async () => {
  const answer = await startApp();
  expect(await answer(here, false)).toBeUndefined();
  expect(phone.allowed).not.toHaveBeenCalled();
});

it.each([
  ["before", true],
  ["after", true],
  ["before", false],
  ["after", false],
])("answers once when the app is back %s its prompt's answer: %s", async (back, allowed) => {
  vi.resetModules();
  const { prepareDeviceRequest } = await import("../personal-calendar/device-requests");
  // Android's prompt puts the app in the background until the owner answers it.
  let active = true;
  const prompt = deferred();
  phone.allowed.mockImplementation(async (_data, ask) => {
    if (ask) {
      active = false;
      await prompt.promise;
    }
    return allowed;
  });
  phone.location.mockImplementation(async () => ({ status: active ? "unknown" : "off" }));
  const waiting = [
    { id: "request", runId: "run", threadId: "thread", operation: here, remainingMs: 90_000 },
  ];
  const report = vi.fn();
  // The chat looks for requests when it opens and whenever the app is back.
  const serve = () =>
    serveNativeRequests({
      deviceKey: "phone",
      current: () => active,
      pending: async () => [...waiting],
      prepare: ({ operation }, live) => prepareDeviceRequest(operation, live),
      claim: async () => waiting.pop() ?? null,
      report: async ({ response }) => report(response),
      failed: report,
    });
  const asking = serve();
  await vi.waitFor(() => expect(active).toBe(false));
  if (back === "before") active = true;
  prompt.resolve();
  await asking;
  active = true;
  await serve();
  const response = allowed
    ? { status: "unavailable", detail: "no_location" }
    : { status: "denied", detail: "location_refused" };
  expect(report.mock.calls).toEqual([[response]]);
});

it("sends at most 25 matches and says when there are more", async () => {
  const answer = await startApp();
  const people = Array.from({ length: 26 }, (_, i) => ({
    name: `Jimin ${i}`,
    emails: [],
    phones: [],
  }));
  phone.contacts.mockResolvedValueOnce(people);
  const data = { contacts: people.slice(0, 25), truncated: true };
  expect(await answer(jimin)).toEqual({ status: "ok", data });
  expect(NativeDeviceResults.search_contacts.parse(data)).toEqual(data);
  expect(phone.contacts).toHaveBeenCalledWith("Jimin", 26);
});

it("reads the days it is asked for, and nothing once the owner refused", async () => {
  const answer = await startApp();
  const days = [
    { date: "2026-12-23", steps: null, sleepMinutes: 432 },
    { date: "2026-12-24", steps: 0, sleepMinutes: null },
  ];
  phone.healthDays.mockResolvedValue(days);
  expect(await answer(twoDays)).toEqual({ status: "ok", data: { days } });
  expect(NativeDeviceResults.read_phone_health.parse({ days })).toEqual({ days });
  expect(phone.healthDays).toHaveBeenCalledExactlyOnceWith(2);
  phone.allowed.mockResolvedValue(false);
  expect(await answer(twoDays)).toEqual({ status: "denied", detail: "health_refused" });
  expect(phone.healthDays).toHaveBeenCalledOnce();
  expect(phone.allowed.mock.calls).toEqual([
    ["health", true],
    ["health", false],
  ]);
});

it("offers both only from a build that has them, never from an iPhone", async () => {
  const named = (modules: object) => describeDevice("phone", "active", modules)?.nativeDeviceApps;
  expect(named({ RakazoClock: {}, RakazoPhoneData: {} })).toEqual([
    "clock",
    "location",
    "contacts",
  ]);
  expect(named({ RakazoClock: {} })).toEqual(["clock"]);
  // Before Android 14 and in a build for the store the module says it reads none.
  expect(named({ RakazoPhoneData: { readsHealth: false } })).toEqual(["location", "contacts"]);
  expect(named({ RakazoPhoneData: { readsHealth: true } })).toContain("health");
  expect(named({ RakazoCalendar: {} })).toBeUndefined();
  native.phone = null;
  expect(await (await startApp())(here)).toEqual({ status: "unavailable" });
});
