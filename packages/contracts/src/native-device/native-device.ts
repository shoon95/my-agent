import * as z from "zod";
import {
  MacMessagesActions,
  MacMessagesOperation,
  MacMessagesResults,
} from "../mac-messages/mac-messages.js";
import {
  CalendarActions,
  CalendarOperation,
  CalendarResults,
  NATIVE_CALENDAR_WINDOW_MS,
} from "../personal-calendar/personal-calendar.js";
import { ClockActions, ClockOperation, ClockResults } from "../personal-clock/personal-clock.js";
import {
  ContactsActions,
  ContactsOperation,
  ContactsResults,
} from "../personal-contacts/personal-contacts.js";
import {
  HealthActions,
  HealthOperation,
  HealthResults,
} from "../personal-health/personal-health.js";
import {
  LocationActions,
  LocationOperation,
  LocationResults,
} from "../personal-location/personal-location.js";
import { MailActions, MailOperation, MailResults } from "../personal-mail/personal-mail.js";
import { NotesActions, NotesOperation, NotesResults } from "../personal-notes/personal-notes.js";

/** Why an owner's phone gave nothing, sent as the `detail` of its answer. */
export const PhoneFailure = z.enum([
  "location_refused",
  "contacts_refused",
  "health_refused",
  "location_off",
  "no_location",
]);
export type PhoneFailure = z.infer<typeof PhoneFailure>;

export type NativeDeviceApp =
  | "notes"
  | "messages"
  | "contacts"
  | "mail"
  | "location"
  | "clock"
  | "health";

/** One request a bot sends to the owner's own device, whichever app answers it. */
export const NativeDeviceOperation = z.discriminatedUnion("action", [
  ...CalendarOperation.options,
  ...NotesOperation.options,
  ...MacMessagesOperation.options,
  ...ContactsOperation.options,
  ...MailOperation.options,
  ...LocationOperation.options,
  ...ClockOperation.options,
  ...HealthOperation.options,
]);
export type NativeDeviceOperation = z.infer<typeof NativeDeviceOperation>;

export const NativeDeviceResults = {
  ...CalendarResults,
  ...NotesResults,
  ...MacMessagesResults,
  ...ContactsResults,
  ...MailResults,
  ...LocationResults,
  ...ClockResults,
  ...HealthResults,
};

export function isCalendarOperation(
  operation: NativeDeviceOperation,
): operation is CalendarOperation {
  return Object.hasOwn(CalendarActions, operation.action);
}

export function isClockOperation(operation: NativeDeviceOperation): operation is ClockOperation {
  return Object.hasOwn(ClockActions, operation.action);
}

/** The app beyond the calendar that must answer this operation, if any. */
export function nativeDeviceApp(operation: { action: string }): NativeDeviceApp | undefined {
  if (Object.hasOwn(NotesActions, operation.action)) return "notes";
  if (Object.hasOwn(MacMessagesActions, operation.action)) return "messages";
  if (Object.hasOwn(ContactsActions, operation.action)) return "contacts";
  if (Object.hasOwn(MailActions, operation.action)) return "mail";
  if (Object.hasOwn(LocationActions, operation.action)) return "location";
  if (Object.hasOwn(ClockActions, operation.action)) return "clock";
  if (Object.hasOwn(HealthActions, operation.action)) return "health";
  return undefined;
}

export const NativeCalendarRequest = z.object({
  id: z.string().min(1).max(512),
  runId: z.string().min(1).max(512),
  threadId: z.string().min(1).max(512),
  remainingMs: z.number().int().min(0).max(NATIVE_CALENDAR_WINDOW_MS),
  operation: NativeDeviceOperation,
});
export type NativeCalendarRequest = z.infer<typeof NativeCalendarRequest>;
