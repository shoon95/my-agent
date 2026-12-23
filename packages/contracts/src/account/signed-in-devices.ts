import * as z from "zod";

/** Under `/api/auth`. */
export const SIGNED_IN_DEVICES_PATH = "/signed-in-devices/list";
export const END_SIGNED_IN_DEVICE_PATH = "/signed-in-devices/revoke";

export const signedInDeviceListSchema = z.object({
  devices: z.array(
    z.object({
      sessionId: z.string(),
      /** Null when the sign-in never said what it came from. */
      name: z.string().nullable(),
      /** Kept to the hour. */
      lastUsedAt: z.string(),
      current: z.boolean(),
    }),
  ),
});
export type SignedInDevice = z.infer<typeof signedInDeviceListSchema>["devices"][number];

export const endSignedInDeviceSchema = z.object({ sessionId: z.string().min(1) });

/** What the phone app calls itself, so its owner can tell it from their other devices. */
export function phoneAppUserAgent(version: string | undefined, device: string, os: string) {
  // Android's HTTP client refuses a header outside printable ASCII.
  return `Rakazo/${version ?? "0"} (${device}; ${os})`.replace(/[^\x20-\x7e]/g, "");
}
