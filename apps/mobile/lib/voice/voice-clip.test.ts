import { describe, expect, it, vi } from "vitest";

const fetchServer = vi.hoisted(() =>
  vi.fn(async () => new Response(JSON.stringify({ text: "Hallo" }), { status: 200 })),
);

const permissions = vi.hoisted(() => ({
  get: vi.fn(async () => ({ granted: true })),
  request: vi.fn(async () => ({ granted: true })),
}));

const disk = vi.hoisted(() => ({ files: new Set<string>(), stop: vi.fn(async () => undefined) }));

vi.mock("expo-audio", () => ({
  RecordingPresets: { HIGH_QUALITY: { ios: {}, android: {}, web: {} } },
  AudioModule: {
    AudioRecorder: class {
      uri = "file:///cache/said.m4a";
      stop = disk.stop;
      record() {}
      release() {}
      getStatus = () => ({ metering: -20 });
      prepareToRecordAsync = async () => disk.files.add(this.uri);
    },
    getRecordingPermissionsAsync: permissions.get,
    requestRecordingPermissionsAsync: permissions.request,
  },
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private uri: string) {}
    base64 = async () => "AAAA";
    delete = () => disk.files.delete(this.uri);
  },
}));
vi.mock("../api/server-headers", () => ({ fetchServer }));
vi.mock("../api/user-error", () => ({
  errorText: (_error: unknown, fallback: string) => fallback,
  voiceAccountErrorText: () => undefined,
}));
vi.mock("./voice", () => ({
  ensureVoiceConsent: vi.fn(async () => undefined),
  setDictationAudio: vi.fn(),
}));
vi.mock("../i18n/i18n", () => ({
  deviceLanguage: vi.fn(async () => "de-AT"),
  getActiveUiLocale: () => "de",
}));

import { microphonePermission, recordClip, transcribeClip } from "./voice-clip";

describe("transcribeClip", () => {
  it.each([
    ["the app's", undefined, "de-AT"],
    ["another", "ja", "ja"],
  ])("tells the provider %s language was spoken", async (_, spoken, language) => {
    const text = await transcribeClip(
      { base64: "AAAA", mimeType: "audio/m4a" },
      new AbortController().signal,
      { apiBase: "https://api.test", headers: {}, sessionGeneration: 1 } as never,
      { spoken },
    );
    expect(text).toBe("Hallo");
    const [, init] = fetchServer.mock.lastCall as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ language });
  });
});

it.each(["read", "dropped", "failed"])("leaves no %s recording on the phone", async (end) => {
  const drop = new AbortController();
  const finish = new AbortController();
  if (end === "failed") disk.stop.mockRejectedValueOnce(new Error("stop failed"));
  const clip = recordClip(drop.signal, finish.signal).catch(() => "failed");
  await vi.waitFor(() => expect(disk.files.size).toBe(1));
  (end === "dropped" ? drop : finish).abort();
  const read = { base64: "AAAA", mimeType: "audio/m4a" };
  expect(await clip).toEqual({ read, dropped: null, failed: "failed" }[end]);
  expect(disk.files.size).toBe(0);
});

describe("microphonePermission", () => {
  // Android opens its prompt even when access is granted, and leaving for it ends a dictation.
  it("does not open the prompt when the microphone is already allowed", async () => {
    expect(await microphonePermission(new AbortController().signal)).toEqual({ granted: true });
    expect(permissions.request).not.toHaveBeenCalled();
  });

  it("does not open the prompt for a session that ended during the lookup", async () => {
    const ended = new AbortController();
    permissions.get.mockImplementationOnce(async () => {
      ended.abort();
      return { granted: false };
    });
    expect(await microphonePermission(ended.signal)).toEqual({ granted: false });
    expect(permissions.request).not.toHaveBeenCalled();
  });
});
