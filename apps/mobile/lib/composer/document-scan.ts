import { t } from "@lingui/core/macro";
import { requireOptionalNativeModule } from "expo-modules-core";

/** Fewer dense or sharp pages can already pass the upload limit, checked once the scan is done. */
const MAX_PAGES = 20;

type DocumentScanner = {
  /** Whether Google Play services already has the scanner's parts. Rejects without the services. */
  isReady(): Promise<boolean>;
  /** Downloads the parts; rejects when that fails or takes too long. */
  install(): Promise<void>;
  /** Readies the scanner to open, which can take a moment. */
  prepare(maxPages: number): Promise<void>;
  /**
   * The scanned pages as one PDF in the app's cache, or null when the scanner was closed. Rejects
   * with ERR_SCAN_LOST when the pages were scanned but not saved.
   */
  open(): Promise<string | null>;
};

// Absent on iOS, on web and in binaries built before the module existed.
const scanner = requireOptionalNativeModule<DocumentScanner>("RakazoDocumentScan");

export const documentScanSupported = scanner !== null;
export const scannerName = () => t`Document scanner`;

/** The first scan on a phone waits for a download, long enough to leave the chat meanwhile. */
export type FirstScan = {
  onDownload(notice: string): void;
  /** Whether the person never left where they asked for the scanner. */
  stillWanted(): boolean;
};

/** The path of the scanned PDF, or null when nothing was scanned. Failures are worded for people. */
export async function scanToPdf({ onDownload, stillWanted }: FirstScan): Promise<string | null> {
  if (!scanner) return null;
  const name = scannerName();
  const unavailable = (cause: unknown) => {
    throw new Error(`${name} (${t`Not available here`})`, { cause });
  };
  if (!(await scanner.isReady().catch(unavailable)) && stillWanted()) {
    onDownload(`${name} (${t`Downloading…`})`);
    await scanner.install().catch((cause) => {
      throw new Error(t`Could not download ${name}. Try again.`, { cause });
    });
  }
  if (stillWanted()) await scanner.prepare(MAX_PAGES).catch(unavailable);
  // Asked last, because the person can leave during any wait above.
  if (!stillWanted()) return null;
  return scanner.open().catch((cause) => {
    // The scanner did open, so without words here the caller says the file was not attached.
    if (cause?.code === "ERR_SCAN_LOST") throw new Error("", { cause });
    return unavailable(cause);
  });
}
