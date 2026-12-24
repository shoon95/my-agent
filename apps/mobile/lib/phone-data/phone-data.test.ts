import type { NativeDeviceOperation } from "@rakazo/contracts";
import { NativeDeviceResults } from "@rakazo/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { describeDevice } from "../personal-calendar/device-requests";

const native = vi.hoisted(() => ({
  phone: { allowed: vi.fn(), location: vi.fn(), contacts: vi.fn() } as Record<
    "allowed" | "location" | "contacts",
    ReturnType<typeof vi.fn>
  > | null,
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => native.phone }));

const phone = native.phone!;
const here: NativeDeviceOperation = { action: "get_current_location", input: {} };
const jimin: NativeDeviceOperation = { action: "search_contacts", input: { query: "Jimin" } };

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
  vi.resetAllMocks();
  native.phone = phone;
  phone.allowed.mockResolvedValue(true);
});

it("shares a rounded place and when the phone was there", async () => {
  const answer = await startApp();
  const at = Date.UTC(2026, 11, 24, 3);
  const place = { latitude: 37.123456, longitude: 127.98765, accuracyMeters: 18.5 };
  phone.location.mockResolvedValue({ status: "found", ...place, at });
  const data = { latitude: 37.123, longitude: 127.988, accuracyMeters: 18.5 };
  const shared = { ...data, capturedAt: "2026-12-24T03:00:00.000Z" };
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

it("offers both only from a build that has them, never from an iPhone", async () => {
  const named = (modules: object) => describeDevice("phone", "active", modules)?.nativeDeviceApps;
  expect(named({ RakazoClock: {}, RakazoPhoneData: {} })).toEqual([
    "clock",
    "location",
    "contacts",
  ]);
  expect(named({ RakazoClock: {} })).toEqual(["clock"]);
  expect(named({ RakazoCalendar: {} })).toBeUndefined();
  native.phone = null;
  expect(await (await startApp())(here)).toEqual({ status: "unavailable" });
});
