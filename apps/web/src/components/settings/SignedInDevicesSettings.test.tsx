// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { SignedInDevicesSettings } from "./SignedInDevicesSettings";

vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Label: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  SectionHeading: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
  toast: { error: vi.fn() },
}));
vi.mock("../ConfirmDialog", () => ({
  ConfirmDialog: ({ title, onConfirm }: { title: string; onConfirm: () => void }) => (
    <button type="button" onClick={onConfirm}>{`Confirm: ${title}`}</button>
  ),
}));

const lastUsedAt = new Date().toISOString();
const laptop = { sessionId: "s1", name: "Chrome (macOS)", lastUsedAt, current: true };
const phone = { sessionId: "s2", name: "Test Phone 1 (Android)", lastUsedAt, current: false };
const old = { sessionId: "s3", name: null, lastUsedAt, current: false };

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;
let signedIn: object[];
const posted: [string, unknown][] = [];

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  signedIn = [laptop, phone, old];
  posted.length = 0;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (init.method !== "POST") return Response.json({ devices: signedIn });
    const body = JSON.parse(String(init.body));
    posted.push([path, body]);
    signedIn = body.sessionId ? [laptop, old] : [laptop];
    return Response.json({ status: true });
  });
  container = document.createElement("div");
  root = createQueryRoot(container);
  await act(async () => root.render(<SignedInDevicesSettings />));
  await act(flush);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const names = () => [...container.querySelectorAll("button")].map((one) => one.ariaLabel);
async function press(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (one) => one.getAttribute("aria-label") === label || one.textContent === label,
  );
  await act(async () => button!.click());
  await act(flush);
}

it("signs out the lost phone and offers nothing for the device in use", async () => {
  expect(container.textContent).toContain("Chrome (macOS)This device");
  expect(names()).toEqual([
    "Sign out Test Phone 1 (Android)",
    "Sign out Unknown device",
    "Sign out of all other devices",
  ]);

  await press("Sign out Test Phone 1 (Android)");
  expect(posted).toEqual([]);
  await press("Confirm: Sign out Test Phone 1 (Android)?");

  expect(posted).toEqual([["/api/auth/signed-in-devices/revoke", { sessionId: "s2" }]]);
  expect(names()).toEqual(["Sign out Unknown device"]);
});

it("signs out every other device at once", async () => {
  await press("Sign out of all other devices");
  await press("Confirm: Sign out of all other devices?");
  expect(posted).toEqual([["/api/auth/revoke-other-sessions", {}]]);
  expect(names()).toEqual([]);
});

it("shows no empty box while the first list is on its way", async () => {
  await act(async () => root.unmount());
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  root = createQueryRoot(container);
  await act(async () => root.render(<SignedInDevicesSettings />));
  expect(container.innerHTML).toBe("");
});
