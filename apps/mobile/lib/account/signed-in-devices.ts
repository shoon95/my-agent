import { t } from "@lingui/core/macro";
import type { SignedInDeviceRequest } from "@rakazo/core";
import { endSignedInDevicesWith, listSignedInDevicesWith } from "@rakazo/core";
import { fetchAuthenticatedAccountJson } from "../api/api";

const request: SignedInDeviceRequest = async (path, input) => {
  const { response, body } = await fetchAuthenticatedAccountJson<unknown>(
    `/api/auth${path}`,
    input
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        }
      : {},
    null,
  );
  return { ok: response.ok, status: response.status, readBody: async () => body };
};

export function listSignedInDevices() {
  return listSignedInDevicesWith(request, t`Could not load`);
}

export function endSignedInDevices(sessionId?: string) {
  return endSignedInDevicesWith(request, sessionId, t`Could not sign out`);
}
