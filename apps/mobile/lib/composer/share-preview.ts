import { inferAttachmentMimeType } from "@rakazo/core";
import type { IncomingShare } from "./incoming-share";

/**
 * Preview source URIs directly: choosing a target must not copy or read entire files. `full` names
 * and shows every file, for a share that can go out from this screen.
 */
export function sharePreview(share: IncomingShare, full = false) {
  const images: IncomingShare["files"] = [];
  const files: IncomingShare["files"] = [];
  for (const file of share.files) {
    const mimeType =
      file.mimeType && file.mimeType !== "application/octet-stream"
        ? file.mimeType
        : (inferAttachmentMimeType(file.name) ??
          inferAttachmentMimeType(file.uri.split(/[?#]/, 1)[0] ?? ""));
    (mimeType?.startsWith("image/") ? images : files).push(file);
  }
  const shown = full ? images.length : 4;
  return {
    text: share.text,
    images: images.slice(0, shown),
    extraImages: Math.max(0, images.length - shown),
    fileCount: files.length,
    fileName: files.length === 1 || full ? files.map((file) => file.name).join("\n") : null,
  };
}
