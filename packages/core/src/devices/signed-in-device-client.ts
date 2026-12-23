import type { SignedInDevice } from "@rakazo/contracts";
import {
  END_SIGNED_IN_DEVICE_PATH,
  SIGNED_IN_DEVICES_PATH,
  signedInDeviceListSchema,
} from "@rakazo/contracts";

/** Reads a route under `/api/auth`, or posts `body` to it. */
export type SignedInDeviceRequest = (
  path: string,
  body?: object,
) => Promise<{ ok: boolean; status: number; readBody: () => Promise<unknown> }>;

export async function listSignedInDevicesWith(
  request: SignedInDeviceRequest,
  failureMessage: string,
): Promise<SignedInDevice[]> {
  const response = await request(SIGNED_IN_DEVICES_PATH);
  const list = signedInDeviceListSchema.safeParse(response.ok ? await response.readBody() : null);
  if (!list.success) throw new Error(failureMessage);
  return list.data.devices;
}

/** Signs one device out, or every device but this one when no session is named. */
export async function endSignedInDevicesWith(
  request: SignedInDeviceRequest,
  sessionId: string | undefined,
  failureMessage: string,
): Promise<void> {
  const response = await (sessionId === undefined
    ? request("/revoke-other-sessions", {})
    : request(END_SIGNED_IN_DEVICE_PATH, { sessionId }));
  // A device that is already gone is what was asked for.
  if (!response.ok && response.status !== 404) throw new Error(failureMessage);
}
