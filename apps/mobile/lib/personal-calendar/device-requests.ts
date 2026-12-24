import type { CalendarResponse, NativeDeviceOperation } from "@rakazo/contracts";
import { isCalendarOperation, isClockOperation } from "@rakazo/contracts";

/** What a message says about this phone, so the bot knows what it can ask it for. */
export function describeDevice(
  nativeCalendarDeviceKey: string | undefined,
  appState: string | null | undefined,
  modules: { RakazoClock?: unknown; RakazoPhoneData?: { readsHealth?: boolean } } | undefined,
) {
  if (!nativeCalendarDeviceKey || appState !== "active") return undefined;
  // Only an Android build that has a module can answer for its apps.
  const nativeDeviceApps = [
    ...(modules?.RakazoClock ? ["clock"] : []),
    ...(modules?.RakazoPhoneData ? ["location", "contacts"] : []),
    ...(modules?.RakazoPhoneData?.readsHealth ? ["health"] : []),
  ];
  return { nativeCalendarDeviceKey, ...(nativeDeviceApps.length ? { nativeDeviceApps } : {}) };
}

/** Readies a request, or returns nothing for one this app cannot answer, which it then never claims. */
export async function prepareDeviceRequest(
  operation: NativeDeviceOperation,
  active: () => boolean,
): Promise<CalendarResponse | { perform: () => Promise<CalendarResponse> } | undefined> {
  if (isClockOperation(operation)) {
    const { runDeviceClock } = await import("../personal-clock/device-clock");
    return { perform: () => runDeviceClock(operation) };
  }
  if (
    operation.action === "get_current_location" ||
    operation.action === "search_contacts" ||
    operation.action === "read_phone_health"
  ) {
    const { preparePhoneData } = await import("../phone-data/phone-data");
    return active() ? preparePhoneData(operation) : undefined;
  }
  if (!isCalendarOperation(operation)) return;
  const { prepareDeviceCalendar, validateDeviceCalendarResult } = await import("./device-calendar");
  if (!active()) return;
  const prepared = await prepareDeviceCalendar(operation, active);
  if ("status" in prepared) return prepared;
  return {
    perform: async () => validateDeviceCalendarResult(operation, await prepared.perform()),
  };
}
