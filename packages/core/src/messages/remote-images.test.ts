import { describe, expect, it } from "vitest";
import { normalizeRemoteImagesPreference } from "./remote-images.js";

describe("normalizeRemoteImagesPreference", () => {
  it("직접 켠 값만 켜고, 고르지 않았거나 모르는 값은 끈다", () => {
    expect(normalizeRemoteImagesPreference("on")).toBe("on");
    expect(normalizeRemoteImagesPreference(" ON ")).toBe("on");
    expect(normalizeRemoteImagesPreference("off")).toBe("off");
    expect(normalizeRemoteImagesPreference(null)).toBe("off");
    expect(normalizeRemoteImagesPreference(undefined)).toBe("off");
    expect(normalizeRemoteImagesPreference("nonsense")).toBe("off");
  });
});
