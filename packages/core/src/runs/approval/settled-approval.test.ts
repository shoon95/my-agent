import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { say } from "./card-words.js";
import { cardTitleText, plainCardTitle } from "./settled-approval.js";

describe("text in a card title", () => {
  it("reads as given, whatever backslashes it holds", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(..."\\\\\\`*_[]<>~|n가 ")), (letters) => {
        const text = letters.join("");
        const title = say("createSpace", cardTitleText(text)).text;
        expect(plainCardTitle(title)).toBe(`Create space “${text}”?`);
      }),
    );
  });

  it("is stored as given where no backslash could be lost", () => {
    for (const text of ["C:\\Users\\kim", "*a* _b_ [c](d)", "a\\"])
      expect(cardTitleText(text)).toBe(text);
  });
});
