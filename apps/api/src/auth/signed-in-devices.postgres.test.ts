import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeSandboxProvider } from "@rakazo/adapters";
import type { SignedInDevice } from "@rakazo/contracts";
import { runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppHandles } from "../app.js";
import { createApp } from "../app.js";

/** What a browser sends back after this answer. */
const sessionCookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const origin = "http://127.0.0.1:5173";
const PHONE = "Rakazo/1.2.3 (Test Phone 1; Android)";
const BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

describe.skipIf(!databaseUrl)("ending one signed-in device", () => {
  let handles: AppHandles;
  let dataDir: string;
  const stamp = Date.now();
  let account = 0;

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "rakazo-signed-in-devices-"));
    handles = await createApp({
      databaseUrl: databaseUrl!,
      dataDir,
      sandboxProvider: "fake",
      sandbox: new FakeSandboxProvider(),
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      signupAllowlist: "",
      webOrigin: origin,
      authUrl: origin,
    });
  });
  afterAll(async () => {
    await handles?.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  const send = (path: string, cookie = "", body?: object, userAgent = BROWSER) =>
    handles.app.request(path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", origin, cookie, "user-agent": userAgent },
      body: body && JSON.stringify(body),
    });
  /** Someone signed in on a browser and a phone, both registered for notifications. */
  async function owner() {
    const email = `signed-in-devices-${stamp}-${++account}@example.test`;
    const body = { email, password: "test-password-123", name: "Owner" };
    const browser = sessionCookies(await send("/api/auth/sign-up/email", "", body));
    const phone = sessionCookies(await send("/api/auth/sign-in/email", "", body, PHONE));
    for (const [name, cookie] of Object.entries({ browser, phone })) {
      const json = { token: `ExponentPushToken[${stamp}-${account}-${name}]` };
      expect((await send("/rpc/notifications/registerPush", cookie, { json })).status).toBe(200);
    }
    return { browser, phone };
  }
  const works = async (cookie: string) => (await send("/rpc/me", cookie, { json: {} })).status;
  const list = async (cookie: string) => {
    const response = await send("/api/auth/signed-in-devices/list", cookie);
    expect(response.status).toBe(200);
    return ((await response.json()) as { devices: SignedInDevice[] }).devices;
  };
  const end = (cookie: string, sessionId: string) =>
    send("/api/auth/signed-in-devices/revoke", cookie, { sessionId });
  const registrations = (sessionId: string) =>
    runAsSystem("count notification registrations", () =>
      handles.prisma.pushRegistration.count({ where: { sessionId } }),
    );

  it("signs out the lost phone at once and leaves the other device alone", async () => {
    const { browser, phone } = await owner();
    const devices = await list(browser);
    expect(devices.map(({ name, current }) => ({ name, current }))).toEqual([
      { name: "Chrome (Windows)", current: true },
      { name: "Test Phone 1 (Android)", current: false },
    ]);
    const [mine, lost] = devices as [SignedInDevice, SignedInDevice];
    expect([await registrations(mine.sessionId), await registrations(lost.sessionId)]).toEqual([
      1, 1,
    ]);

    expect((await end(browser, lost.sessionId)).status).toBe(200);

    expect(await works(phone)).toBe(401);
    expect(await works(browser)).toBe(200);
    expect([await registrations(mine.sessionId), await registrations(lost.sessionId)]).toEqual([
      1, 0,
    ]);
    expect((await list(browser)).map(({ sessionId }) => sessionId)).toEqual([mine.sessionId]);
    const recorded = await runAsSystem("read what the security record says", async () => {
      const { userId } = await handles.prisma.session.findUniqueOrThrow({
        where: { id: mine.sessionId },
      });
      return handles.prisma.securityEvent.findMany({
        where: { userId, type: "auth.session.revoked" },
        select: { metadata: true },
      });
    });
    expect(recorded).toEqual([{ metadata: { via: "/signed-in-devices/revoke" } }]);
  });

  it("answers another person's device like one that does not exist", async () => {
    const other = await owner();
    const [theirs] = await list(other.phone);
    const { browser } = await owner();

    const foreign = await end(browser, theirs!.sessionId);
    const unknown = await end(browser, "no-such-session");
    expect([foreign.status, unknown.status]).toEqual([404, 404]);
    expect(await foreign.text()).toBe(await unknown.text());
    expect([await works(other.browser), await works(other.phone)]).toEqual([200, 200]);
  });
});
