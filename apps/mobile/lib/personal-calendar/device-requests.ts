import type { CalendarResponse, NativeDeviceOperation } from "@rakazo/contracts";
import { isCalendarOperation, isClockOperation } from "@rakazo/contracts";

/** What a message says about this phone, so the bot can ask it for the calendar or the clock. */
export function describeDevice(
  nativeCalendarDeviceKey: string | undefined,
  appState: string | null | undefined,
  modules: { RakazoClock?: unknown } | undefined,
) {
  if (!nativeCalendarDeviceKey || appState !== "active") return undefined;
  // Only an Android build that has the module can answer for the clock.
  return {
    nativeCalendarDeviceKey,
    ...(modules?.RakazoClock ? { nativeDeviceApps: ["clock"] } : {}),
  };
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
  if (!isCalendarOperation(operation)) return;
  const { prepareDeviceCalendar, validateDeviceCalendarResult } = await import("./device-calendar");
  if (!active()) return;
  const prepared = await prepareDeviceCalendar(operation, active);
  if ("status" in prepared) return prepared;
  return {
    perform: async () => validateDeviceCalendarResult(operation, await prepared.perform()),
  };
}
