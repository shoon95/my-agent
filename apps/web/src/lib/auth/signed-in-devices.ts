import { t } from "@lingui/core/macro";
import type { SignedInDeviceRequest } from "@rakazo/core";
import {
  endSignedInDevicesWith,
  listSignedInDevicesWith,
  readBoundedJsonResponse,
} from "@rakazo/core";

const request: SignedInDeviceRequest = async (path, body) => {
  const response = await fetch(`/api/auth${path}`, {
    ...(body && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(8_000),
  });
  return {
    ok: response.ok,
    status: response.status,
    readBody: () => readBoundedJsonResponse<unknown>(response, 64 * 1024),
  };
};

export function listSignedInDevices() {
  return listSignedInDevicesWith(request, t`Could not load`);
}

export function endSignedInDevices(sessionId?: string) {
  return endSignedInDevicesWith(request, sessionId, t`Could not sign out`);
}
