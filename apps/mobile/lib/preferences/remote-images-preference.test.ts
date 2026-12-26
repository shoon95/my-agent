import { REMOTE_IMAGES_STORAGE_KEY } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
}));

describe("mobile remote images preference", () => {
  beforeEach(() => {
    store.clear();
    vi.resetModules();
  });

  it("respects a saved opt-out from startup", async () => {
    const { getCachedRemoteImagesEnabled, loadRemoteImagesPreference } = await import(
      "./remote-images-preference"
    );
    expect(getCachedRemoteImagesEnabled()).toBe(false);
    store.set(REMOTE_IMAGES_STORAGE_KEY, "off");
    await loadRemoteImagesPreference();
    expect(getCachedRemoteImagesEnabled()).toBe(false);
  });

  it("고른 값이 없으면 바깥 그림을 열지 않고, 켜 둔 값은 그대로 따른다", async () => {
    const { getCachedRemoteImagesEnabled, loadRemoteImagesPreference, subscribeRemoteImages } =
      await import("./remote-images-preference");
    const listener = vi.fn();
    subscribeRemoteImages(listener);

    await expect(loadRemoteImagesPreference()).resolves.toBe("off");
    expect(getCachedRemoteImagesEnabled()).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    vi.resetModules();
    store.set(REMOTE_IMAGES_STORAGE_KEY, "on");
    const saved = await import("./remote-images-preference");
    await expect(saved.loadRemoteImagesPreference()).resolves.toBe("on");
    expect(saved.getCachedRemoteImagesEnabled()).toBe(true);
  });

  it("keeps a choice made while startup is reading storage", async () => {
    const { loadRemoteImagesPreference, setRemoteImagesPreference, getCachedRemoteImagesEnabled } =
      await import("./remote-images-preference");
    const { getItemAsync } = await import("expo-secure-store");
    const read = deferred<string | null>();
    const started = deferred();
    vi.mocked(getItemAsync).mockImplementationOnce(() => {
      started.resolve();
      return read.promise;
    });
    const loading = loadRemoteImagesPreference();
    await started.promise;
    await setRemoteImagesPreference("off");
    read.resolve(null);
    await expect(loading).resolves.toBe("off");
    expect(getCachedRemoteImagesEnabled()).toBe(false);
    expect(store.get(REMOTE_IMAGES_STORAGE_KEY)).toBe("off");
  });
});
