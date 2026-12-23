import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  exists: true,
  headers: {} as Record<string, string>,
  generation: 1,
  base64: vi.fn(async () => "aGVsbG8="),
  start: vi.fn(),
  rpc: vi.fn(async (_proc: string, _body: unknown, _options?: unknown) => ({ id: "from-rpc" })),
  consent: vi.fn(async (..._args: unknown[]) => undefined),
  reachable: vi.fn(),
}));
vi.mock("expo-file-system", () => ({
  UploadType: { BINARY_CONTENT: 0 },
  File: class {
    size = 24 * 1024 * 1024;
    constructor(private uri: string) {}
    get exists() {
      return state.exists;
    }
    base64 = state.base64;
    createUploadTask(url: string, options: object) {
      return { uploadAsync: () => state.start(this.uri, url, options) };
    }
  },
}));
vi.mock("../api/api", () => ({
  aiConsentCoalesceKey: () => "key",
  allowPromptedAiConsent: vi.fn(),
  currentApiBase: () => "https://api.example.test",
  httpError: (message: string, response: Response) =>
    Object.assign(new Error(message), { status: response.status }),
  noteServerReachable: state.reachable,
  rpc: state.rpc,
}));
vi.mock("../api/request-consent", () => ({ ensureMobileRequestConsent: state.consent }));
vi.mock("../api/server-headers", () => ({ serverHeaders: () => state.headers }));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => state.generation }));

const { isServerUnreachable } = await import("@rakazo/core");
const { uploadArtifactFile } = await import("./artifact-upload");
const context = {
  apiBase: "https://api.example.test",
  headers: { authorization: "Bearer fake-token", "x-rakazo-space-id": "space-1" },
  sessionGeneration: 1,
  selectionGeneration: 1,
};
const upload = () =>
  uploadArtifactFile(
    { botId: "bot-1", expectedThreadId: "thread-1" },
    { uri: "file:///outbox/0", name: "계약서 스캔.pdf", mimeType: "application/pdf" },
    "nonce:0",
    context,
  );
const reply = (status: number, body: unknown) =>
  state.start.mockResolvedValue({ status, headers: {}, body: JSON.stringify(body) });

beforeEach(() => {
  state.exists = true;
  state.headers = {};
  state.generation = 1;
  reply(200, { id: "artifact-1" });
});
afterEach(() => vi.clearAllMocks());

it("streams the file from disk after consent, without reading it into memory", async () => {
  await expect(upload()).resolves.toEqual({ id: "artifact-1" });
  const [uri, url, options] = state.start.mock.lastCall!;
  expect(uri).toBe("file:///outbox/0");
  expect(new URL(url).pathname).toBe("/api/artifacts");
  expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
    botId: "bot-1",
    expectedThreadId: "thread-1",
    mimeType: "application/pdf",
    clientNonce: "nonce:0",
  });
  expect(options.headers).toEqual({
    ...context.headers,
    origin: "rakazo://",
    "content-type": "application/octet-stream",
    "x-rakazo-file-name": encodeURIComponent("계약서 스캔.pdf"),
  });
  expect(state.consent.mock.invocationCallOrder[0]).toBeLessThan(
    state.start.mock.invocationCallOrder[0]!,
  );
  expect(state.base64).not.toHaveBeenCalled();
  expect(state.reachable).toHaveBeenLastCalledWith(true);
});

it.each(["an older server", "a server behind custom headers"])(
  "sends one JSON body to %s",
  async (server) => {
    if (server === "an older server") reply(404, { error: "Not found" });
    else state.headers = { "x-proxy-key": "fake" };
    await expect(upload()).resolves.toEqual({ id: "from-rpc" });
    expect(state.start).toHaveBeenCalledTimes(server === "an older server" ? 1 : 0);
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith(
      "artifacts/create",
      expect.objectContaining({ contentBase64: "aGVsbG8=", clientNonce: "nonce:0" }),
      // A minute, plus the time 24 MiB takes at 32 bytes per millisecond.
      { requestContext: context, timeoutMs: 60_000 + 786_432 },
    );
  },
);

it("shows the server's own words when it refuses a file", async () => {
  reply(413, { error: "Attachment exceeds the 25 MiB limit" });
  const error = await upload().catch((cause: unknown) => cause);
  expect(error).toMatchObject({ message: "Attachment exceeds the 25 MiB limit", status: 413 });
  expect(isServerUnreachable(error)).toBe(false);
});

it("reports a dropped connection as one the queue waits out", async () => {
  state.start.mockRejectedValue(new Error("unexpected end of stream"));
  const error = await upload().catch((cause: unknown) => cause);
  expect(isServerUnreachable(error)).toBe(true);
  expect(state.reachable).toHaveBeenLastCalledWith(false);
});

it("starts nothing for a missing file or a session that ended during consent", async () => {
  state.exists = false;
  await expect(upload()).rejects.toThrow("ATTACHMENT_UNAVAILABLE");
  state.exists = true;
  state.consent.mockImplementationOnce(async () => {
    state.generation = 2;
  });
  await expect(upload()).rejects.toThrow("Session changed");
  expect(state.start).not.toHaveBeenCalled();
});
