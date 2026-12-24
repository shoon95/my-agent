import { t } from "@lingui/core/macro";
import {
  ATTACHMENT_IMAGE_MAX_EDGE,
  ATTACHMENT_IMAGE_QUALITY,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_COUNT,
} from "@rakazo/contracts";
import {
  attachmentExtensionForMimeType,
  inferAttachmentMimeType,
  isStaticPng,
  localDateKey,
  PNG_ANIMATION_HEADER_BYTES,
} from "@rakazo/core";
import * as DocumentPicker from "expo-document-picker";
import { File, FileMode } from "expo-file-system";
import type * as ImageManipulatorModule from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { FirstScan } from "./document-scan";
import { scannerName, scanToPdf } from "./document-scan";
import type { DroppedFile } from "./file-drop";
import { releaseDroppedFile } from "./file-drop";
import type { PickedAttachment, PickSkip } from "./pick-attachments-filter.js";
import {
  attachmentCountSkipReason,
  attachmentSizeSkipReason,
  attachmentSkipReason,
  filterPickedAttachments,
  pickedAttachment,
} from "./pick-attachments-filter.js";

export type { PickedAttachment, PickSkip } from "./pick-attachments-filter.js";

let imageManipulator: typeof ImageManipulatorModule | null | undefined;

function loadImageManipulator() {
  if (imageManipulator !== undefined) return imageManipulator;
  imageManipulator = null;
  try {
    if (requireOptionalNativeModule("ExpoImageManipulator")) {
      imageManipulator = require("expo-image-manipulator") as typeof ImageManipulatorModule;
    }
  } catch {
    // Older binaries may not be able to load the package.
  }
  return imageManipulator;
}

function photoName(asset: ImagePicker.ImagePickerAsset, id: string | number): string {
  const mimeType = asset.mimeType;
  const extension = mimeType?.startsWith("image/") ? attachmentExtensionForMimeType(mimeType) : "";
  return asset.fileName ?? `photo-${id}${extension || ".jpg"}`;
}

function compressedImageName(name: string, format: ImageManipulatorModule.SaveFormat): string {
  const extension = format === "png" ? ".png" : ".jpg";
  return `${name.replace(/\.[^./\\]+$/, "") || "photo"}${extension}`;
}

async function prepareImage(
  uri: string,
  name: string,
  sourceMimeType: string | null | undefined,
  width: number | undefined,
  height: number | undefined,
) {
  const mimeType = inferAttachmentMimeType(name, sourceMimeType ?? undefined);
  // HEIC and HEIF are accepted as files, but a photo still converts to JPEG; if it cannot,
  // report it as unsupported instead of sending a format that most viewers cannot open.
  const needsConversion = mimeType === "image/heic" || mimeType === "image/heif";
  const unconverted = needsConversion ? null : mimeType;
  // Preserve animation and transparency in GIF and WebP images.
  if (mimeType === "image/gif" || mimeType === "image/webp") {
    return { uri, name, mimeType, width, height };
  }
  const needsResize = width && height && Math.max(width, height) > ATTACHMENT_IMAGE_MAX_EDGE;
  // Photo formats that viewers cannot open (such as HEIC) convert even when already small.
  if (!needsResize && mimeType && !needsConversion) {
    return { uri, name, mimeType, width, height };
  }
  if (mimeType === "image/png") {
    try {
      const handle = new File(uri).open(FileMode.ReadOnly);
      try {
        if (!isStaticPng(await handle.readBytes(PNG_ANIMATION_HEADER_BYTES))) {
          return { uri, name, mimeType, width, height };
        }
      } finally {
        handle.close();
      }
    } catch {
      // Never flatten a PNG when its animation metadata cannot be inspected.
      return { uri, name, mimeType, width, height };
    }
  }
  const manipulator = loadImageManipulator();
  if (!manipulator) return { uri, name, mimeType: unconverted, width, height };
  const format =
    mimeType === "image/png" ? manipulator.SaveFormat.PNG : manipulator.SaveFormat.JPEG;
  try {
    const context = manipulator.ImageManipulator.manipulate(uri);
    if (needsResize) {
      context.resize(
        width >= height
          ? { width: ATTACHMENT_IMAGE_MAX_EDGE }
          : { height: ATTACHMENT_IMAGE_MAX_EDGE },
      );
    }
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ compress: ATTACHMENT_IMAGE_QUALITY, format });
    return {
      uri: saved.uri,
      name: compressedImageName(name, format),
      mimeType: format === "png" ? "image/png" : "image/jpeg",
      width: saved.width ?? width,
      height: saved.height ?? height,
    };
  } catch {
    // An unreadable or unsupported image should not block the whole picker.
    return { uri, name, mimeType: unconverted, width, height };
  }
}

/** Zero when the device cannot tell; the server then checks the size itself. */
function fileSize(uri: string): number {
  const info = new File(uri).info();
  if (!info.exists) throw new Error("File is unavailable");
  return info.size ?? 0;
}

export async function pickFromLibrary(
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
  maxCount = ATTACHMENT_MAX_COUNT,
): Promise<{
  attachments: PickedAttachment[];
  skipped: PickSkip[];
}> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    quality: 1,
  });
  if (result.canceled) return { attachments: [], skipped: [] };
  const attachments: PickedAttachment[] = [];
  const skipped: PickSkip[] = [];
  const prepareAsset = async (asset: ImagePicker.ImagePickerAsset) => {
    const originalName = photoName(asset, asset.assetId ?? Date.now());
    try {
      const prepared = await prepareImage(
        asset.uri,
        originalName,
        asset.mimeType,
        asset.width,
        asset.height,
      );
      return { ok: true as const, candidate: { ...prepared, size: fileSize(prepared.uri) } };
    } catch {
      return { ok: false as const, name: originalName };
    }
  };
  let offset = 0;
  while (offset < result.assets.length) {
    const room = Math.max(0, maxCount - (existingCount + attachments.length));
    if (room === 0) {
      // Once full, report the rest without decoding or reading them.
      for (const asset of result.assets.slice(offset)) {
        const originalName = photoName(asset, asset.assetId ?? Date.now());
        const filtered = filterPickedAttachments(
          existingCount + attachments.length,
          [
            {
              name: originalName,
              mimeType: inferAttachmentMimeType(originalName, asset.mimeType ?? undefined),
              size: 0,
              uri: asset.uri,
            },
          ],
          maxBytes,
          maxCount,
        );
        skipped.push(...filtered.skipped);
      }
      break;
    }
    const batch = result.assets.slice(offset, offset + room);
    offset += batch.length;
    const prepared = await Promise.all(batch.map(prepareAsset));
    for (const item of prepared) {
      if (!item.ok) {
        // One unreadable photo must not discard the rest of the selection.
        skipped.push({ name: item.name, reason: "could not read" });
        continue;
      }
      const filtered = filterPickedAttachments(
        existingCount + attachments.length,
        [item.candidate],
        maxBytes,
        maxCount,
      );
      attachments.push(...filtered.attachments);
      skipped.push(...filtered.skipped);
    }
  }
  return { attachments, skipped };
}

export async function takePhoto(
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
  maxCount = ATTACHMENT_MAX_COUNT,
): Promise<{
  attachments: PickedAttachment[];
  skipped: PickSkip[];
}> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    return { attachments: [], skipped: [{ name: "camera", reason: "permission denied" }] };
  }
  const result = await ImagePicker.launchCameraAsync({ quality: 1 });
  if (result.canceled) return { attachments: [], skipped: [] };
  const asset = result.assets[0];
  if (!asset) return { attachments: [], skipped: [] };
  const originalName = photoName(asset, Date.now());
  const prepared = await prepareImage(
    asset.uri,
    originalName,
    asset.mimeType,
    asset.width,
    asset.height,
  );
  try {
    return filterPickedAttachments(
      existingCount,
      [{ ...prepared, size: fileSize(prepared.uri) }],
      maxBytes,
      maxCount,
    );
  } catch {
    // The camera delivered a photo this build cannot read; report it instead of throwing.
    return { attachments: [], skipped: [{ name: prepared.name, reason: "could not read" }] };
  }
}

/** Deletes a scan that no draft or message needs any more. */
export function deleteScan(uri: string) {
  try {
    new File(uri).delete();
  } catch {
    // Already gone; the next app start empties the folder.
  }
}

/** Scans paper pages into one PDF attachment. Its file is ours to delete, with deleteScan. */
export async function scanDocument(
  existingCount: number,
  maxBytes: number,
  maxCount: number,
  first: FirstScan,
): Promise<{
  attachments: PickedAttachment[];
  skipped: PickSkip[];
}> {
  if (existingCount >= maxCount) {
    // Said before the scanner opens, so nobody scans pages that have no room.
    const reason = attachmentCountSkipReason(maxCount);
    return { attachments: [], skipped: [{ name: scannerName(), reason }] };
  }
  const uri = await scanToPdf(first);
  if (uri === null) return { attachments: [], skipped: [] };
  const now = new Date();
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(".");
  const when = `${localDateKey(now)} ${time}`;
  const name = `${t`Scan ${when}`}.pdf`;
  try {
    const candidate = { name, mimeType: "application/pdf", size: fileSize(uri), uri };
    const result = filterPickedAttachments(existingCount, [candidate], maxBytes, maxCount);
    if (!result.attachments.length) deleteScan(uri);
    return result;
  } catch {
    return { attachments: [], skipped: [{ name, reason: "could not read" }] };
  }
}

export async function pickDocuments(
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
  maxCount = ATTACHMENT_MAX_COUNT,
): Promise<{
  attachments: PickedAttachment[];
  skipped: PickSkip[];
}> {
  const result = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled) return { attachments: [], skipped: [] };
  const attachments: PickedAttachment[] = [];
  const skipped: PickSkip[] = [];
  for (const asset of result.assets ?? []) {
    const name = asset.name ?? "file";
    if (existingCount + attachments.length >= maxCount) {
      skipped.push({ name, reason: attachmentCountSkipReason(maxCount) });
      continue;
    }
    const mimeType = inferAttachmentMimeType(name, asset.mimeType ?? undefined);
    let size: number;
    try {
      size = fileSize(asset.uri);
    } catch {
      // One unreadable document must not discard the rest of the selection.
      skipped.push({ name, reason: "could not read" });
      continue;
    }
    const filtered = filterPickedAttachments(
      existingCount + attachments.length,
      [{ name, mimeType, size, uri: asset.uri }],
      maxBytes,
      maxCount,
    );
    attachments.push(...filtered.attachments);
    skipped.push(...filtered.skipped);
  }
  return { attachments, skipped };
}

export async function readDroppedFiles(
  files: DroppedFile[],
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
  notCopied: readonly string[] = [],
  maxCount = ATTACHMENT_MAX_COUNT,
): Promise<{
  attachments: PickedAttachment[];
  skipped: PickSkip[];
}> {
  const skipped: PickSkip[] = notCopied.map((name) => ({
    name,
    reason: attachmentCountSkipReason(maxCount),
  }));
  const attachments: PickedAttachment[] = [];
  // Resized copies live outside the dropped-file cache, so an unused one is deleted here.
  const resized: string[] = [];
  const attached = new Set<string>();
  try {
    for (const file of files) {
      let { uri, name, size } = file;
      let mimeType = inferAttachmentMimeType(name, file.mimeType || undefined);
      const full = existingCount + attachments.length >= maxCount;
      if (!full && uri && file.width && file.height && mimeType?.startsWith("image/")) {
        const prepared = await prepareImage(uri, name, mimeType, file.width, file.height);
        if (prepared.uri !== uri) {
          resized.push(prepared.uri);
          let resizedSize: number | undefined;
          try {
            resizedSize = new File(prepared.uri).info().size;
          } catch {
            // Keeps the original when the resized copy cannot be measured.
          }
          if (resizedSize !== undefined) {
            ({ uri, name } = prepared);
            mimeType = inferAttachmentMimeType(name, prepared.mimeType ?? undefined);
            size = resizedSize;
          }
        }
      }
      const reason = attachmentSkipReason(
        { name, size: size ?? 0, mimeType },
        existingCount,
        attachments.length,
        maxBytes,
        maxCount,
      );
      if (reason) {
        skipped.push({ name, reason });
        continue;
      }
      if (!uri) {
        // A file the native side could not copy is reported like one that cannot be read.
        skipped.push({ name, reason: "permission denied" });
        continue;
      }
      try {
        size = fileSize(uri);
      } catch {
        // A copy that vanished or cannot be read costs that file only.
        skipped.push({ name, reason: "permission denied" });
        continue;
      }
      if (size > maxBytes) {
        skipped.push({ name, reason: attachmentSizeSkipReason(maxBytes) });
        continue;
      }
      attached.add(uri);
      attachments.push(pickedAttachment({ name, mimeType, size, uri }));
    }
  } finally {
    await Promise.allSettled([
      ...files.flatMap(({ uri }) => (uri && !attached.has(uri) ? [releaseDroppedFile(uri)] : [])),
      ...resized.filter((uri) => !attached.has(uri)).map(async (uri) => new File(uri).delete()),
    ]);
  }
  return { attachments, skipped };
}

export async function readSharedFiles(
  files: Array<{ uri: string; name: string; mimeType: string | null }>,
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
  maxCount = ATTACHMENT_MAX_COUNT,
) {
  // Loaded with the first share, so ordinary pickers never pull the share module.
  const { copyIncomingShareFile } = await import("./incoming-share");
  const attachments: PickedAttachment[] = [];
  const skipped: PickSkip[] = [];
  const failedFiles: typeof files = [];
  // The source share file of each attachment, so its copy can follow the attachment around.
  const sources: string[] = [];
  for (const file of files) {
    if (existingCount + attachments.length >= maxCount) {
      skipped.push({ name: file.name, reason: attachmentCountSkipReason(maxCount) });
      continue;
    }
    try {
      const copy = await copyIncomingShareFile(file.uri, maxBytes);
      if (!copy) {
        skipped.push({ name: file.name, reason: attachmentSizeSkipReason(maxBytes) });
        continue;
      }
      const { uri, name } = copy;
      const mimeType = inferAttachmentMimeType(name, copy.mimeType || file.mimeType || undefined);
      const result = filterPickedAttachments(
        existingCount + attachments.length,
        // Measured again: a sender can report a wrong size.
        [{ name, mimeType, size: fileSize(uri), uri }],
        maxBytes,
        maxCount,
      );
      attachments.push(...result.attachments);
      if (result.attachments.length) sources.push(file.uri);
      else new File(uri).delete();
      skipped.push(...result.skipped);
    } catch {
      skipped.push({ name: file.name, reason: "could not read" });
      failedFiles.push(file);
    }
  }
  return { attachments, skipped, failedFiles, sources };
}
