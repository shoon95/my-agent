import type {
  CalendarResponse,
  ContactInfo,
  ContactsOperation,
  HealthDay,
  HealthOperation,
  LocationOperation,
  PhoneFailure,
} from "@rakazo/contracts";
import { CONTACTS_SEARCH_LIMIT } from "@rakazo/contracts";
import { requireOptionalNativeModule } from "expo-modules-core";

type Place = { latitude: number; longitude: number; accuracyMeters?: number; ageMs: number };
type RakazoPhoneDataNative = {
  /** Whether the owner lets the app read it, after Android's own prompt when `ask` is set. */
  allowed(data: "location" | "contacts" | "health", ask: boolean): Promise<boolean>;
  /** Where the phone is, or last was. This can take 15 seconds. */
  location(): Promise<{ status: "off" | "unknown" } | ({ status: "found" } & Place)>;
  contacts(query: string, limit: number): Promise<ContactInfo[]>;
  healthDays(days: number): Promise<HealthDay[]>;
};

const asks = {
  get_current_location: "location",
  search_contacts: "contacts",
  read_phone_health: "health",
} as const;

/** Prompts shown since the app started. One closed without an answer is not shown again. */
const asked = new Set<string>();

const failed = (status: "denied" | "unavailable", detail: PhoneFailure): CalendarResponse => ({
  status,
  detail,
});

export async function preparePhoneData(
  operation: LocationOperation | ContactsOperation | HealthOperation,
): Promise<CalendarResponse | { perform: () => Promise<CalendarResponse> }> {
  const phone = requireOptionalNativeModule<RakazoPhoneDataNative>("RakazoPhoneData");
  if (!phone) return { status: "unavailable" };
  const data = asks[operation.action];
  const ask = !asked.has(data);
  asked.add(data);
  if (!(await phone.allowed(data, ask))) return failed("denied", `${data}_refused`);
  return {
    perform: async () => {
      if (operation.action === "search_contacts") return search(phone, operation.input.query);
      if (operation.action === "get_current_location") return locate(phone);
      return { status: "ok", data: { days: await phone.healthDays(operation.input.days) } };
    },
  };
}

async function locate(phone: RakazoPhoneDataNative): Promise<CalendarResponse> {
  const place = await phone.location();
  if (place.status !== "found")
    return failed("unavailable", place.status === "off" ? "location_off" : "no_location");
  const { latitude, longitude, accuracyMeters, ageMs } = place;
  return {
    status: "ok",
    data: {
      // About 100 metres, rounded before it leaves the phone.
      latitude: Number(latitude.toFixed(3)),
      longitude: Number(longitude.toFixed(3)),
      accuracyMeters,
      capturedAt: new Date(Date.now() - ageMs).toISOString(),
      ageSeconds: Math.round(ageMs / 1000),
    },
  };
}

async function search(phone: RakazoPhoneDataNative, query: string): Promise<CalendarResponse> {
  const found = await phone.contacts(query, CONTACTS_SEARCH_LIMIT + 1);
  const contacts = found.slice(0, CONTACTS_SEARCH_LIMIT);
  return { status: "ok", data: { contacts, truncated: found.length > contacts.length } };
}
