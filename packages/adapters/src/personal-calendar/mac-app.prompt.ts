import type { CalendarResponse, NativeDeviceOperation } from "@rakazo/contracts";
import { nativeDeviceApp, PhoneFailure } from "@rakazo/contracts";

const phoneErrors: Record<PhoneFailure, string> = {
  location_refused:
    "The owner has not allowed this app to use the phone's location, and the app does not ask twice. Tell them once that they can turn it on in the phone's Settings, under Apps, this app, Permissions, Location. Do not call this again in this reply; ask which area to use instead. When they ask again later, call it again.",
  contacts_refused:
    "The owner has not allowed this app to read the phone's contacts, and the app does not ask twice. Tell them once that they can turn it on in the phone's Settings, under Apps, this app, Permissions, Contacts. Do not call this again in this reply. When they ask again later, call it again.",
  health_refused:
    "The owner has not allowed this app to read the phone's health records, and the app does not ask twice. Tell them once that they can turn it on by searching for Health Connect in the phone's Settings, under App permissions, this app. Do not call this again in this reply. When they ask again later, call it again.",
  location_off:
    "Location is turned off for the whole phone. Ask the owner to turn it on in the phone's Settings, under Location, or ask which area to use.",
  no_location:
    "The phone could not find where it is and knows no earlier place. Ask the owner which area to use.",
};

const DEVICE_EXPIRED =
  "The owner's phone or Mac did not respond before the request expired. Ask the owner to open this chat in the app they sent it from and send a new message to try again.";

const errors = {
  location: {
    denied: "Location Services is off for Rakazo on the Mac.",
    cancelled: "The owner chose not to share their location.",
    unavailable: "The location is unavailable in this run.",
    unsupported:
      "The location is only available when the owner sends the message from the app on an Android phone or on a Mac.",
    expired: DEVICE_EXPIRED,
    uncertain: "The location is unavailable in this run.",
  },
  contacts: {
    denied: "Contacts access was denied on the Mac.",
    cancelled: "The owner cancelled this contacts search.",
    unavailable: "Contacts are unavailable in this run.",
    unsupported:
      "Contacts work only in a private chat sent from the app on the owner's Android phone or Mac.",
    expired: DEVICE_EXPIRED,
    uncertain: "The contacts search did not finish. Try again.",
  },
  health: {
    denied: "Access to the phone's health records was denied.",
    cancelled: "The owner cancelled this request.",
    unavailable: "The phone's health records are unavailable in this run.",
    unsupported:
      "Health records work only in a private chat sent from the app on the owner's phone with Android 14 or later.",
    expired: DEVICE_EXPIRED,
    uncertain: "The phone's health records are unavailable in this run.",
  },
  mail: {
    denied: "Access to Mail was denied on the Mac.",
    cancelled: "The owner cancelled this Mail request.",
    unavailable: "Mail or that message is unavailable in this run.",
    unsupported:
      "Mail is only available when the owner sends the message from the desktop app on a Mac.",
    expired:
      "The Mac did not respond before the request expired. Ask the owner to open this chat in the desktop app and send a new message to try again.",
    uncertain: "The draft may have been saved. Ask the owner to check their drafts.",
  },
  notes: {
    denied: "Access to Notes was denied on the Mac.",
    cancelled: "The owner cancelled this Notes request.",
    unavailable: "Notes or that note is unavailable in this run.",
    unsupported:
      "Notes is only available when the owner sends the message from the desktop app on a Mac.",
    expired:
      "The Mac did not respond before the request expired. Ask the owner to open this chat in the desktop app and send a new message to try again.",
    uncertain: "The note may have been saved. Search for it before creating another.",
  },
  messages: {
    denied:
      "macOS refused Rakazo access to Messages. Ask the owner to turn on Rakazo under Full Disk Access, and under Automation to send, in System Settings, Privacy & Security.",
    cancelled: "The owner cancelled this on their Mac.",
    unavailable:
      "Messages is unavailable in this run. It works only in a private chat the owner wrote from the desktop app on a Mac.",
    unsupported:
      "Messages is unavailable in this run. It works only in a private chat the owner wrote from the desktop app on a Mac.",
    expired:
      "The Mac did not respond in time. Ask the owner to open this chat in the desktop app on their Mac and send a new message to try again.",
    uncertain: "The text may have been sent. Read that chat before sending it again.",
  },
};
export function macAppFailure(
  operation: NativeDeviceOperation,
  status: Exclude<CalendarResponse["status"], "ok">,
  detail?: string,
) {
  const phone = PhoneFailure.safeParse(detail);
  if (phone.success) return phoneErrors[phone.data];
  const app = nativeDeviceApp(operation);
  return app && app !== "clock" ? errors[app][status] : "Unavailable";
}

export const EARLIER_LOCATION =
  "The owner's phone was here minutesAgo minutes ago. Tell the owner that when you use it.";

export const HEALTH_PART_REFUSED =
  "The owner has not allowed this app to read what notAllowed lists. Give what you have, and tell them once that they can turn the rest on by searching for Health Connect in the phone's Settings, under App permissions, this app.";

export const HEALTH_NOT_KEPT = "The answer was not kept. Call this again if you need it.";

export const LOCATION_INPUT_UNAVAILABLE =
  "Do not send or save one-time location coordinates. Use a place name or ask the owner which area to use.";
