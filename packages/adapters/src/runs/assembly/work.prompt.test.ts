import { expect, it } from "vitest";
import { workInstruction } from "./work.prompt.js";

const without = (...names: string[]) => workInstruction((name) => !names.includes(name));

it("leaves the ask to the app's card only where browser_act can show one", () => {
  expect(without()).toContain("press that button alone in its own call without asking in chat");
  expect(without("browser_act")).not.toContain("without asking in chat");
});

it("takes a login in chat first and names only the tools a run has", () => {
  const all = without();
  expect(all).toContain("open that one step with request_takeover or request_secret");
  expect(all.indexOf("request_secret login card")).toBeLessThan(
    all.indexOf("Use request_takeover only for what a card cannot do"),
  );
  expect(without("request_takeover")).not.toContain("request_takeover");
  expect(without("request_secret")).toContain("hand over that step alone with request_takeover");
  expect(without("request_takeover", "request_secret", "ask_user")).not.toMatch(
    /request_takeover|request_secret|ask_user|sign-in is where/,
  );
});
