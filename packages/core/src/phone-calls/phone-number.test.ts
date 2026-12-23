import { describe, expect, it } from "vitest";
import type { CallingCode } from "./phone-number.js";
import { callableNumber, callingCodesFor, displayPhoneNumber } from "./phone-number.js";

const KOREA: CallingCode[] = ["82"];
const BOTH: CallingCode[] = ["1", "82"];

describe("callableNumber", () => {
  it("normalizes US and Canadian numbers to E.164", () => {
    expect(callableNumber("(800) 555-0199")).toEqual({ number: "+18005550199" });
    expect(callableNumber("+1 416.555.0123")).toEqual({ number: "+14165550123" });
    expect(callableNumber("1-212-555-0100")).toEqual({ number: "+12125550100" });
  });

  it("refuses numbers outside the plan or incomplete", () => {
    expect(callableNumber("+44 20 7946 0958")).toHaveProperty("error");
    expect(callableNumber("555-0199")).toHaveProperty("error");
    expect(callableNumber("call 800 555 0199")).toHaveProperty("error");
  });

  it("answers Korean numbers as before when only the US and Canada are allowed", () => {
    const abroad = { error: "Only US and Canadian numbers can be called." };
    const partial = {
      error: "That is not a full US or Canadian phone number with its area code.",
    };
    expect(callableNumber("+82 2-2000-0000")).toEqual(abroad);
    expect(callableNumber("+82 10-2000-0000")).toEqual(abroad);
    expect(callableNumber("010-2000-0000")).toEqual(partial);
    expect(callableNumber("1588-0000")).toEqual(partial);
    expect(callableNumber("02-2000-0000")).toEqual({
      error: "That is not a valid US or Canadian phone number.",
    });
  });

  it("refuses emergency, N11 and premium-rate numbers", () => {
    expect(callableNumber("911")).toHaveProperty("error");
    expect(callableNumber("(911) 555-0100")).toHaveProperty("error");
    expect(callableNumber("(212) 411-0100")).toHaveProperty("error");
    expect(callableNumber("(900) 555-0100")).toHaveProperty("error");
    expect(callableNumber("(212) 976-0100")).toHaveProperty("error");
    // Caribbean numbers share +1 but are international, and a classic toll-fraud target.
    expect(callableNumber("+1 876 555 0100")).toHaveProperty("error");
    expect(callableNumber("(809) 555-0100")).toHaveProperty("error");
  });
});

// Made-up numbers throughout: right in shape, never dialed.
describe("callableNumber with South Korea allowed", () => {
  it.each([
    ["+82220000000", ["02-2000-0000", "0220000000", "02) 2000-0000", "+82 (0)2-2000-0000"]],
    ["+8222000000", ["02-200-0000", "+82 2 200 0000", "(+82) 2-200-0000", "+8222000000"]],
    ["+82318000000", ["031-800-0000", "031.800.0000", "+82-31-800-0000", "+82 031-800-0000"]],
    ["+824420000000", ["044-2000-0000", "044 20000000"]],
    ["+821020000000", ["010-2000-0000", "01020000000", "+82 10-2000-0000"]],
    ["+827020000000", ["070-2000-0000", "+827020000000"]],
    ["+8215880000", ["1588-0000", "15880000", "+82 1588-0000"]],
    ["+8216610000", ["1661-0000", "+8216610000"]],
    ["+8216660000", ["1666-0000", "1666 0000"]],
    ["+8216680000", ["1668-0000", "+82 1668-0000"]],
  ])("reads every way to write %s as one number", (number, writings) => {
    for (const written of writings) {
      expect([written, callableNumber(written, KOREA)]).toEqual([written, { number }]);
      expect([written, callableNumber(written, BOTH)]).toEqual([written, { number }]);
    }
  });

  it.each([
    ["emergency and short numbers", ["112", "119", "110", "1339", "+82 112", "+82119", "1330"]],
    ["short numbers after an area code", ["02-112", "031-120", "02-112-0000", "+82 2-119-0000"]],
    ["premium-rate", ["060-200-0000", "060-2000-0000", "+82 60-200-0000"]],
    ["personal, messaging and toll-free", ["050-2000-0000", "0507-2000-0000", "030-2000-0000"]],
    ["toll-free", ["080-200-0000", "+82 80-200-0000"]],
    ["international prefixes", ["001-1-212-555-0100", "002-82-2-200-0000", "00700-1-212-555-0100"]],
    ["carrier prefixes", ["082-2-200-0000", "081-02-200-0000", "+82 00 1 212 555 0100"]],
    [
      "satellite, pager, old mobile",
      [
        "0100-200-0000",
        "010-1234-5678",
        "011-200-0000",
        "012-2000-0000",
        "013-200-0000",
        "015-200-0000",
      ],
    ],
    [
      "collect calls and other services",
      ["1541-0000", "1677-0000", "1682-0000", "1400-00", "1700-0000"],
    ],
    [
      "area codes that do not exist",
      ["034-200-0000", "045-200-0000", "065-200-0000", "09-200-0000"],
    ],
    ["the wrong length", ["02-20-0000", "02-20000-0000", "010-200-0000", "1588-000", "1588-00000"]],
    ["an extension", ["02-200-0000-1", "+82 2-200-0000-1", "1588-0000-1"]],
    ["another country's way of writing", ["03-1200-0000", "+81 3-1200-0000", "+850 2-200-0000"]],
    ["a missing 0 or +", ["2-200-0000", "10-2000-0000", "82-2-200-0000", "82-10-2000-0000"]],
  ])("refuses %s", (_kind, writings) => {
    for (const written of writings) {
      for (const codes of [KOREA, BOTH]) {
        expect([written, callableNumber(written, codes)]).toEqual([
          written,
          { error: expect.any(String) },
        ]);
      }
    }
  });

  it("asks for the country instead of calling the US with a Korean number", () => {
    // Without +1 each of these is a full US number.
    for (const written of ["82-2-200-0000", "32-3200-0000", "70-2200-0000", "1661-2000-000"]) {
      expect(callableNumber(written)).toHaveProperty("number");
      expect(callableNumber(written, BOTH)).toEqual({
        error: expect.stringContaining("Which country is this number in?"),
      });
      expect(callableNumber(written, KOREA)).toHaveProperty("error");
    }
    expect(callableNumber("(800) 555-0199", BOTH)).toEqual({
      error: expect.stringContaining("Which country is this number in?"),
    });
    expect(callableNumber("+1 (800) 555-0199", BOTH)).toEqual({ number: "+18005550199" });
    expect(callableNumber("+1 876 555 0100", BOTH)).toHaveProperty("error");
    expect(callableNumber("+1 (800) 555-0199", KOREA)).toEqual({
      error: "Only South Korean numbers can be called.",
    });
  });
});

describe("callingCodesFor", () => {
  it("allows the US and Canada unless told otherwise", () => {
    for (const unset of [undefined, "", " , "]) expect(callingCodesFor(unset)).toEqual(["1"]);
    expect(callingCodesFor("US,CA")).toEqual(["1"]);
    expect(callingCodesFor("KR")).toEqual(["82"]);
    expect(callingCodesFor("us, ca, kr")).toEqual(["1", "82"]);
  });

  it("refuses a country it does not know and half of a shared plan", () => {
    expect(() => callingCodesFor("KR,JP,82")).toThrow(/unknown JP, 82/);
    expect(() => callingCodesFor("US,KR")).toThrow(/US and CA together/);
  });
});

describe("displayPhoneNumber", () => {
  it("formats numbers as their country writes them and leaves others alone", () => {
    expect(displayPhoneNumber("+18005550199")).toBe("(800) 555-0199");
    expect(displayPhoneNumber("+8222000000")).toBe("02-200-0000");
    expect(displayPhoneNumber("+824420000000")).toBe("044-2000-0000");
    expect(displayPhoneNumber("+821020000000")).toBe("010-2000-0000");
    expect(displayPhoneNumber("+8215880000")).toBe("1588-0000");
    expect(displayPhoneNumber("+442079460958")).toBe("+442079460958");
  });
});
