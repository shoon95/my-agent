import { describe, expect, it } from "vitest";
import { withPersonalName, withPersonalNames } from "./personal-name.js";

describe("personal name", () => {
  it.each([
    ["Rakazo에 오신 것을 환영합니다", "모아에 오신 것을 환영합니다"],
    ["Rakazo. AI agents that get real work done.", "모아. AI agents that get real work done."],
    ["Update Rakazo to use Rakazo.", "Update 모아 to use 모아."],
  ])("renames %s", (text, renamed) => {
    expect(withPersonalName(text)).toBe(renamed);
  });

  it.each([
    "support@rakazo.com",
    "https://Rakazo.com/terms",
    "rakazo://pair",
    "Rakazo credits",
    "Rakazo 크레딧",
    "Rakazo Cloud",
    "RakazoError",
  ])("keeps %s", (text) => {
    expect(withPersonalName(text)).toBe(text);
  });

  it("renames a catalog's wording and leaves its keys to be looked up", () => {
    expect(
      withPersonalNames({
        "Open Rakazo": ["Rakazo 열기\nRakazo"],
        a1: ["Rakazo에 ", ["name"], " 연결"],
      }),
    ).toEqual({ "Open Rakazo": ["모아 열기\n모아"], a1: ["모아에 ", ["name"], " 연결"] });
  });
});
