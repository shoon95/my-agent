import { RESPONSE_STREAMING_STORAGE_KEY } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
}));

describe("mobile response streaming preference", () => {
  beforeEach(() => {
    store.clear();
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  it("streams until the person turns it off", async () => {
    const {
      getCachedResponseStreamingEnabled,
      loadResponseStreamingPreference,
      setResponseStreamingPreference,
    } = await import("./response-streaming");
    await loadResponseStreamingPreference();
    expect(getCachedResponseStreamingEnabled()).toBe(true);
    await setResponseStreamingPreference("off");
    expect(getCachedResponseStreamingEnabled()).toBe(false);
  });

  it("shows no reply being written until the account's own choice is read", async () => {
    const { accountStreamReplies } = await import("./response-streaming");
    expect(accountStreamReplies(undefined)).toBe(false);
    expect(accountStreamReplies({ chatPreferences: { streamReplies: false } } as never)).toBe(
      false,
    );
    expect(accountStreamReplies({ chatPreferences: { streamReplies: null } } as never)).toBeNull();
  });

  it("never streams for someone who turned it off, even before the device's choice is read", async () => {
    const {
      getCachedResponseStreamingEnabled,
      loadResponseStreamingPreference,
      subscribeResponseStreaming,
    } = await import("./response-streaming");
    store.set(RESPONSE_STREAMING_STORAGE_KEY, "off");
    const listener = vi.fn();
    subscribeResponseStreaming(listener);
    expect(getCachedResponseStreamingEnabled()).toBe(false);
    await expect(loadResponseStreamingPreference()).resolves.toBe("off");
    expect(listener).not.toHaveBeenCalled();
  });

  it("tells subscribers once an empty device choice turns streaming on", async () => {
    const { loadResponseStreamingPreference, subscribeResponseStreaming } = await import(
      "./response-streaming"
    );
    const listener = vi.fn();
    subscribeResponseStreaming(listener);
    await expect(loadResponseStreamingPreference()).resolves.toBe("on");
    expect(listener).toHaveBeenCalledOnce();
  });

  it("notifies subscribers before SecureStore finishes", async () => {
    const gate = deferred();
    const { setItemAsync } = await import("expo-secure-store");
    vi.mocked(setItemAsync).mockImplementation(async () => {
      await gate.promise;
    });
    const {
      getCachedResponseStreamingEnabled,
      loadResponseStreamingPreference,
      setResponseStreamingPreference,
      subscribeResponseStreaming,
    } = await import("./response-streaming");
    await loadResponseStreamingPreference();
    const listener = vi.fn();
    subscribeResponseStreaming(listener);

    const pending = setResponseStreamingPreference("off");
    expect(getCachedResponseStreamingEnabled()).toBe(false);
    expect(listener).toHaveBeenCalledOnce();
    gate.resolve();
    await pending;
  });

  it("normalizes an empty stored value to on", async () => {
    store.set(RESPONSE_STREAMING_STORAGE_KEY, "");
    const { loadResponseStreamingPreference } = await import("./response-streaming");
    await expect(loadResponseStreamingPreference()).resolves.toBe("on");
  });

  it("keeps a choice made while startup is reading storage", async () => {
    const {
      loadResponseStreamingPreference,
      setResponseStreamingPreference,
      getCachedResponseStreamingEnabled,
    } = await import("./response-streaming");
    const { getItemAsync } = await import("expo-secure-store");
    const read = deferred<string | null>();
    const started = deferred();
    vi.mocked(getItemAsync).mockImplementationOnce(() => {
      started.resolve();
      return read.promise;
    });
    const loading = loadResponseStreamingPreference();
    await started.promise;
    await setResponseStreamingPreference("off");
    read.resolve("on");
    await expect(loading).resolves.toBe("off");
    expect(getCachedResponseStreamingEnabled()).toBe(false);
  });
});
