import type { AttachmentMimeType } from "@rakazo/contracts";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT, attachmentSizeLabel } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";

export type PickedAttachment = {
  id: string;
  name: string;
  mimeType: AttachmentMimeType;
  /** The app's own copy on this device. Only its path is kept: ten large files do not fit in memory. */
  uri: string;
  previewUri?: string;
  width?: number;
  height?: number;
};

export type PickSkip = { name: string; reason: string };

export function attachmentCountSkipReason(maxCount = ATTACHMENT_MAX_COUNT): string {
  return `max ${maxCount} attachments`;
}

export function attachmentSizeSkipReason(maxBytes: number): string {
  return `over ${attachmentSizeLabel(maxBytes)}`;
}

/**
 * Why a candidate cannot become an attachment, or null when it can. Callers can
 * ask before reading the content, so a rejected file is never loaded.
 */
export function attachmentSkipReason(
  candidate: { name: string; size: number; mimeType: string | null },
  existingCount: number,
  acceptedCount: number,
  maxBytes = ATTACHMENT_MAX_BYTES,
  maxCount = ATTACHMENT_MAX_COUNT,
): string | null {
  if (existingCount + acceptedCount >= maxCount) {
    return attachmentCountSkipReason(maxCount);
  }
  if (candidate.size > maxBytes) return attachmentSizeSkipReason(maxBytes);
  if (!candidate.mimeType) return "unsupported type";
  return null;
}

export function filterPickedAttachments(
  existingCount: number,
  candidates: Array<{
    name: string;
    mimeType: string | null;
    size: number;
    uri: string;
    width?: number;
    height?: number;
  }>,
  maxBytes = ATTACHMENT_MAX_BYTES,
  maxCount = ATTACHMENT_MAX_COUNT,
): { attachments: PickedAttachment[]; skipped: PickSkip[] } {
  const attachments: PickedAttachment[] = [];
  const skipped: PickSkip[] = [];
  for (const candidate of candidates) {
    const reason = attachmentSkipReason(
      candidate,
      existingCount,
      attachments.length,
      maxBytes,
      maxCount,
    );
    if (reason) {
      skipped.push({ name: candidate.name, reason });
      continue;
    }
    attachments.push(pickedAttachment(candidate));
  }
  return { attachments, skipped };
}

export function pickedAttachment(
  candidate: Parameters<typeof filterPickedAttachments>[1][number],
): PickedAttachment {
  return {
    id: newClientId(),
    name: candidate.name,
    mimeType: candidate.mimeType as AttachmentMimeType,
    uri: candidate.uri,
    previewUri: candidate.mimeType?.startsWith("image/") ? candidate.uri : undefined,
    ...(candidate.width && candidate.height
      ? { width: candidate.width, height: candidate.height }
      : {}),
  };
}
