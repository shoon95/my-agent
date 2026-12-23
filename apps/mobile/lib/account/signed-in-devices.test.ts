import { beforeEach, expect, it, vi } from "vitest";
import { fetchAuthenticatedAccountJson } from "../api/api";
import { endSignedInDevices, listSignedInDevices } from "./signed-in-devices";

vi.mock("../api/api", () => ({ fetchAuthenticatedAccountJson: vi.fn() }));

const call = vi.mocked(fetchAuthenticatedAccountJson);
const answer = (status: number, body: unknown = null) =>
  call.mockResolvedValue({ response: new Response(null, { status }), body });
beforeEach(() => call.mockReset());

it("lists the devices the server names", async () => {
  const lastUsedAt = "2026-12-22T00:00:00.000Z";
  const devices = [{ sessionId: "s1", name: null, lastUsedAt, current: true }];
  answer(200, { devices });
  expect(await listSignedInDevices()).toEqual(devices);
  expect(call.mock.calls[0]?.[0]).toBe("/api/auth/signed-in-devices/list");
});

it.each([
  [404, null],
  [200, null],
])("fails readably on a %i answer without a list", async (status, body) => {
  answer(status, body);
  await expect(listSignedInDevices()).rejects.toThrow("Could not load");
});

it.each([
  ["s2", "/api/auth/signed-in-devices/revoke", '{"sessionId":"s2"}'],
  [undefined, "/api/auth/revoke-other-sessions", "{}"],
])("signs out %s", async (sessionId, path, body) => {
  answer(200);
  await endSignedInDevices(sessionId);
  expect(call.mock.calls).toEqual([
    [path, expect.objectContaining({ method: "POST", body }), null],
  ]);
});

it("counts a device that is already gone as signed out, and nothing else", async () => {
  answer(404);
  await endSignedInDevices("s2");
  answer(500);
  await expect(endSignedInDevices("s2")).rejects.toThrow("Could not sign out");
});
