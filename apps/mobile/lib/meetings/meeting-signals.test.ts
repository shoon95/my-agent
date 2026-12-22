import { expect, it } from "vitest";
import { meetingSignals } from "./meeting-signals";

it("reads split and batched meeting notices without refreshing on heartbeats", () => {
  const parse = meetingSignals();
  const push = (s: string) => parse(new TextEncoder().encode(s));
  expect(push("retry: 2000\ndata: refr")).toBe(false);
  expect(push("esh\n\n: heartbeat\n\n")).toBe(true);
  expect(push(": heartbeat\n\ndata: chang")).toBe(false);
  expect(push("e\r\n\r\ndata: change\n\n")).toBe(true);
  expect(push("data: unrelated\n\n")).toBe(false);
  expect(() => push("x".repeat(4100))).toThrow();
});
