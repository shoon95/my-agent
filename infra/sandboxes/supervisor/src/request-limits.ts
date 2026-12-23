import type { HonoRequest, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { maxUploadSizeBytes } from "./context.js";

export const MAX_SUPERVISOR_REQUEST_BYTES = 1024 * 1024;
function supervisorFileContentLimit(maxBytes: number): number {
  // Preserve the internal workspace-write allowance as well as configured chat uploads.
  return Math.max(16 * 1024 * 1024, Math.ceil(maxBytes / 3) * 4);
}

export const MAX_SUPERVISOR_FILE_REQUEST_BYTES =
  supervisorFileContentLimit(maxUploadSizeBytes) + 64 * 1024;

/** Keep normal control requests small; a file arrives raw by PUT, or as base64 JSON by POST. */
export function supervisorRequestBodyLimit(
  method: string,
  pathname: string,
  maxBytes = maxUploadSizeBytes,
): number {
  if (!/^\/computers\/[^/]+\/files\/?$/.test(pathname)) return MAX_SUPERVISOR_REQUEST_BYTES;
  if (method === "PUT") return Math.max(16 * 1024 * 1024, maxBytes);
  return method === "POST"
    ? supervisorFileContentLimit(maxBytes) + 64 * 1024
    : MAX_SUPERVISOR_REQUEST_BYTES;
}

export function supervisorFileWriteSchema(maxBytes = maxUploadSizeBytes) {
  return z.object({
    path: z.string(),
    content: z.string().max(supervisorFileContentLimit(maxBytes)),
    executable: z.boolean().optional(),
  });
}

/**
 * PUT carries the file's raw bytes. A worker that predates it POSTs base64 JSON, which holds
 * several copies of the file at once in this small process.
 */
export async function supervisorFileWrite(request: HonoRequest) {
  if (request.method === "PUT") {
    return {
      path: request.query("path") ?? "",
      content: Buffer.from(await request.arrayBuffer()),
      executable: request.query("executable") === "1",
    };
  }
  const body = supervisorFileWriteSchema().parse(await request.json());
  return { ...body, content: Buffer.from(body.content, "base64") };
}

export const limitSupervisorRequestBody: MiddlewareHandler = async (c, next) => {
  return bodyLimit({
    maxSize: supervisorRequestBodyLimit(c.req.method, c.req.path),
    onError: (context) => context.json({ error: "Request body is too large." }, 413),
  })(c, next);
};
