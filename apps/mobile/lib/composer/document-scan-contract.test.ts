import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const kotlin = readFileSync(
  new URL(
    "../../modules/rakazo-document-scan/android/src/main/java/com/rakazo/documentscan/RakazoDocumentScanModule.kt",
    import.meta.url,
  ),
  "utf8",
);

it("scans with the camera only, into one PDF of limited pages", () => {
  expect(kotlin).toContain(".setGalleryImportAllowed(false)");
  expect(kotlin).toContain(".setPageLimit(maxPages)");
  expect(kotlin).toContain(".setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF)");
});

it("empties both cache folders when the app starts, and Google's after every scan", () => {
  expect(kotlin).toContain('get() = File(appContext.cacheDirectory, "scans")');
  expect(kotlin).toContain('get() = File(appContext.cacheDirectory, "mlkit_docscan_ui_client")');
  expect(kotlin).toMatch(
    /OnCreate \{\s+scans\.deleteRecursively\(\)\s+delivered\.deleteRecursively\(\)\s+\}/,
  );
  expect(kotlin).toMatch(/finally \{\s+waiting = null\s+delivered\.deleteRecursively\(\)/);
  expect(kotlin).toContain("outcome.await().keepIn(scans)");
});

it("tells a scan that was lost from a phone that cannot scan", () => {
  expect(kotlin).toMatch(/catch \(lost: IOException\) \{\s+throw CodedException\("ERR_SCAN_LOST"/);
});

it("ends a scan whose activity is gone and deletes the PDF that comes later", () => {
  expect(kotlin).toContain(
    "OnActivityDestroys { waiting?.complete(ScanOutcome(finished = false, pdf = null)) }",
  );
  expect(kotlin).toContain(
    "OnActivityEntersForeground { if (waiting == null) delivered.deleteRecursively() }",
  );
});

it("counts only a finished scanner as scanned", () => {
  expect(kotlin).toContain("ScanOutcome(finished = resultCode == Activity.RESULT_OK,");
});

it("tells a phone without Google services from one that has to download", () => {
  expect(kotlin).toMatch(/AsyncFunction\("isReady"\)[^}]+if \(services in NO_SERVICES\) throw/);
  expect(kotlin).toMatch(/withTimeout\(INSTALL_TIMEOUT_MS\) \{[^}]+installed\.await\(\)/);
});
