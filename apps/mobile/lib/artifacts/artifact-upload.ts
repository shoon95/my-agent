import type { AttachmentMimeType } from "@rakazo/contracts";
import { aiDataUsesForProcedure, isUnreachableStatus } from "@rakazo/core";
import { File, UploadType } from "expo-file-system";
import type { ApiRequestContext } from "../api/api";
import {
  aiConsentCoalesceKey,
  allowPromptedAiConsent,
  currentApiBase,
  httpError,
  noteServerReachable,
  rpc,
} from "../api/api";
import { ensureMobileRequestConsent } from "../api/request-consent";
import { serverHeaders } from "../api/server-headers";
import { currentSessionGeneration } from "../api/session";
import { errorText } from "../api/user-error";

export type ArtifactUploadTarget =
  | { botId: string; expectedThreadId?: string }
  | { groupId: string };

const RPC_UPLOAD_TIMEOUT_MS = 60_000;
/** Slowest connection an upload held in one JSON body still finishes on. */
const RPC_UPLOAD_MIN_BYTES_PER_MS = 32;

/** The server's own words; none when a proxy in front of it answered with a page. */
function refusal(body: string): string {
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    return typeof error === "string" ? error : "";
  } catch {
    return "";
  }
}

/**
 * Uploads one file from disk. The native task streams it, so its bytes never enter JS memory,
 * and gives up only after 60 seconds without progress, however large the file is.
 */
export async function uploadArtifactFile(
  target: ArtifactUploadTarget,
  attachment: { uri: string; name: string; mimeType: AttachmentMimeType },
  clientNonce: string,
  context: ApiRequestContext,
): Promise<{ id: string }> {
  const file = new File(attachment.uri);
  if (!file.exists) throw new Error("ATTACHMENT_UNAVAILABLE");
  const { name, mimeType } = attachment;
  const input = { ...target, name, mimeType, clientNonce };
  const uploadAsJson = async () =>
    rpc(
      "artifacts/create",
      { ...input, contentBase64: await file.base64() },
      {
        requestContext: context,
        timeoutMs: RPC_UPLOAD_TIMEOUT_MS + (file.size ?? 0) / RPC_UPLOAD_MIN_BYTES_PER_MS,
      },
    );
  // The native task follows redirects, which could carry these headers to another origin.
  if (Object.keys(serverHeaders(context.apiBase)).length) return uploadAsJson();

  await ensureMobileRequestConsent(
    rpc,
    allowPromptedAiConsent,
    "artifacts/create",
    input,
    aiDataUsesForProcedure("artifacts/create", input),
    context,
    undefined,
    aiConsentCoalesceKey(context),
  );
  if (context.sessionGeneration !== currentSessionGeneration()) throw new Error("Session changed");
  const noteReachable = (reachable: boolean) => {
    if (
      context.sessionGeneration === currentSessionGeneration() &&
      context.apiBase === currentApiBase()
    )
      noteServerReachable(reachable);
  };
  const query = new URLSearchParams({ mimeType, clientNonce });
  for (const [key, value] of Object.entries(target)) if (value) query.set(key, value);
  const result = await file
    .createUploadTask(`${context.apiBase}/api/artifacts?${query}`, {
      uploadType: UploadType.BINARY_CONTENT,
      sessionType: "foreground",
      headers: {
        ...context.headers,
        origin: "rakazo://",
        "content-type": "application/octet-stream",
        "x-rakazo-file-name": encodeURIComponent(name),
      },
    })
    .uploadAsync()
    .catch((error: unknown) => {
      // The file is on this device, so what failed is the connection; its native text varies.
      noteReachable(false);
      throw new TypeError("Network request failed", { cause: error });
    });
  // An older server has no such route; the RPC also reports a chat that is really gone.
  if (result.status === 404) return uploadAsJson();
  noteReachable(!isUnreachableStatus(result.status));
  const response = new Response(result.body, { status: result.status, headers: result.headers });
  if (response.ok) return JSON.parse(result.body) as { id: string };
  throw httpError(errorText(refusal(result.body)), response);
}
