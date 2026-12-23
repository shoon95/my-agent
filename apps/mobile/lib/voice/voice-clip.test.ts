import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchServer = vi.hoisted(() =>
  vi.fn(async () => new Response(JSON.stringify({ text: "Hallo" }), { status: 200 })),
);

const permissions = vi.hoisted(() => ({
  get: vi.fn(async () => ({ granted: true })),
  request: vi.fn(async () => ({ granted: true })),
}));

const disk = vi.hoisted(() => ({ files: new Set<string>(), stop: vi.fn(async () => undefined) }));

// The recorder as expo-audio's Android module keeps it: paused when the app leaves, resumed when it
// comes back, and native code throws when either reaches one that is already ending.
const phone = vi.hoisted(() => {
  const state = { recording: false, pausedBySystem: false, ended: false, pauses: 0 };
  const live = () => {
    if (state.ended) throw new Error("resume failed.");
  };
  return {
    state,
    whileStopping: () => undefined as void,
    leaveApp() {
      if (!state.recording) return;
      live();
      state.recording = false;
      state.pausedBySystem = true;
    },
    returnToApp() {
      if (!state.pausedBySystem) return;
      live();
      state.recording = true;
      state.pausedBySystem = false;
    },
  };
});

vi.mock("expo-audio", () => ({
  AudioModule: {
    getRecordingPermissionsAsync: permissions.get,
    requestRecordingPermissionsAsync: permissions.request,
    AudioRecorder: class {
      uri = "file:///cache/said.m4a";
      prepareToRecordAsync = async () => disk.files.add(this.uri);
      record = () => {
        phone.state.recording = true;
      };
      pause = () => {
        phone.state.pauses += 1;
        Object.assign(phone.state, { recording: false, pausedBySystem: false });
      };
      stop = async () => {
        phone.state.ended = true;
        phone.whileStopping();
        await disk.stop();
      };
      release = () => undefined;
      getStatus = () => ({ metering: phone.state.recording ? -10 : undefined });
    },
  },
  RecordingPresets: { HIGH_QUALITY: { ios: {}, android: {}, web: {} } },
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

import { Platform } from "react-native";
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
      { spoken, threadId: "side-1" },
    );
    expect(text).toBe("Hallo");
    const [, init] = fetchServer.mock.lastCall as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ language, threadId: "side-1" });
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

describe("recordClip", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(phone.state, {
      recording: false,
      pausedBySystem: false,
      ended: false,
      pauses: 0,
    });
    phone.whileStopping = () => undefined;
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(Platform, { OS: "android" });
  });

  // A native error on return is not a rejected promise: it blanks the whole app.
  it("lets the app come back while a cancelled recording is still stopping", async () => {
    phone.whileStopping = phone.returnToApp;
    const cancel = new AbortController();
    const clip = recordClip(cancel.signal, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(400);
    phone.leaveApp();
    cancel.abort();
    await vi.advanceTimersByTimeAsync(200);
    expect(await clip).toBeNull();
  });

  it("lets the app leave while a finished dictation is still stopping, and keeps its words", async () => {
    phone.whileStopping = phone.leaveApp;
    const stopped = new AbortController();
    const clip = recordClip(new AbortController().signal, stopped.signal);
    await vi.advanceTimersByTimeAsync(400);
    stopped.abort();
    await vi.advanceTimersByTimeAsync(200);
    expect(await clip).toEqual({ base64: "AAAA", mimeType: "audio/m4a" });
  });

  it("ends an iPhone recording without a pause first", async () => {
    Object.assign(Platform, { OS: "ios" });
    const stopped = new AbortController();
    const clip = recordClip(new AbortController().signal, stopped.signal);
    await vi.advanceTimersByTimeAsync(400);
    stopped.abort();
    await vi.advanceTimersByTimeAsync(200);
    expect(await clip).not.toBeNull();
    expect(phone.state.pauses).toBe(0);
  });
});
