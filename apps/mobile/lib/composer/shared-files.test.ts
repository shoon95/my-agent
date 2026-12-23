import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ copy: vi.fn(), size: 3, deleted: [] as string[] }));
vi.mock("./incoming-share", () => ({ copyIncomingShareFile: state.copy }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-image-picker", () => ({}));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => null,
  Platform: { OS: "android" },
}));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private uri: string) {}
    info() {
      return { exists: true, size: state.size };
    }
    delete() {
      state.deleted.push(this.uri);
    }
  },
}));
const { readSharedFiles } = await import("./pick-attachments");
const files = Array.from({ length: 7 }, (_, i) => ({
  uri: `content://photo/${i}`,
  name: `${i}.png`,
  mimeType: "image/png",
}));
beforeEach(() => {
  vi.clearAllMocks();
  state.size = 3;
  state.deleted = [];
  state.copy.mockImplementation(async (uri: string) => {
    const name = `${uri.split("/").at(-1)}.png`;
    return { uri: `file:///cache/${name}`, name, mimeType: "image/png" };
  });
});
describe("shared files", () => {
  it("uses the configured share count before copying extra files", async () => {
    const result = await readSharedFiles(files, 1, 1024, 6);
    expect(result.attachments).toHaveLength(5);
    expect(result.skipped).toEqual(
      files.slice(5).map((file) => ({ name: file.name, reason: "max 6 attachments" })),
    );
    expect(state.copy).toHaveBeenCalledTimes(5);
  });

  it("keeps readable files and reports individual failures", async () => {
    state.copy.mockRejectedValueOnce(new Error("unreadable"));
    const result = await readSharedFiles(files.slice(0, 3));
    expect(result.attachments).toHaveLength(2);
    expect(result.failedFiles).toEqual([files[0]]);
    expect(result.skipped).toEqual([{ name: "0.png", reason: "could not read" }]);
    expect(result.attachments[0]?.previewUri).toBe("file:///cache/1.png");
    expect(result.sources).toEqual([files[1]?.uri, files[2]?.uri]);
  });
  it("does not copy or read beyond the remaining attachment limit", async () => {
    const result = await readSharedFiles(files, 2);
    expect(result.attachments).toHaveLength(2);
    expect(result.skipped).toHaveLength(5);
    expect(state.copy).toHaveBeenCalledTimes(2);
    expect(state.deleted).toEqual([]);
  });
  it("reports oversized sources without retrying", async () => {
    state.copy.mockResolvedValueOnce(null);
    const result = await readSharedFiles(files.slice(0, 1), 0, 1024 * 1024);
    expect(result.attachments).toEqual([]);
    expect(result.failedFiles).toEqual([]);
    expect(result.skipped[0]?.reason).toBe("over 1 MiB");
  });
  it("deletes a copy that turned out larger than its sender reported", async () => {
    state.size = 2 * 1024 * 1024;
    const result = await readSharedFiles(files.slice(0, 1), 0, 1024 * 1024);
    expect(result.attachments).toEqual([]);
    expect(result.skipped[0]?.reason).toBe("over 1 MiB");
    expect(state.deleted).toEqual(["file:///cache/0.png"]);
  });
  it("reads nothing when the composer is full", async () => {
    expect((await readSharedFiles(files, 4)).skipped).toHaveLength(7);
    expect(state.copy).not.toHaveBeenCalled();
  });
});
