import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  request,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import test, { type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { appHost, bindRakazo } from "../src/rakazo";

/** The relay in front of a core whose account answers the test gives. */
async function relayTo(t: TestContext, answer: (res: ServerResponse) => void) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync("/tmp/moa-signed-out-");
  writeFileSync(dir + "/owner", "owner");
  const api = createServer((_req, res) => answer(res)).listen(0, "127.0.0.1");
  await once(api, "listening");
  const address = api.address();
  assert.ok(address && typeof address !== "string");
  const socketPath = dir + "/web.sock";
  const relay = bindRakazo(
    socketPath,
    dir + "/owner",
    (_req, res) => res.writeHead(200).write("data: refresh\n\n"),
    address.port,
  );
  t.after(() => {
    for (const server of [api, relay]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });
  await once(relay, "listening");
  return request({
    socketPath,
    path: "/ext/moa/events",
    headers: { host: appHost, cookie: "login=owner" },
  }).end();
}
const signedIn = JSON.stringify({
  user: { id: "owner" },
  session: { userId: "owner" },
});

test("a signal stream ends within 30 seconds of its device being signed out", async (t) => {
  let core: "signed in" | "restarting" | "signed out" = "signed in";
  let checks = 0;
  const req = await relayTo(t, (res) => {
    checks++;
    if (core === "restarting") res.writeHead(503);
    res.end(core === "signed out" ? "null" : signedIn);
  });
  const [stream] = (await once(req, "response")) as [IncomingMessage];
  stream.on("error", () => undefined);
  let open = true;
  stream.resume().on("close", () => (open = false));
  const openAfterCheck = async (state: typeof core) => {
    core = state;
    t.mock.timers.tick(30_000);
    await sleep(200);
    return open;
  };
  assert.equal(await openAfterCheck("signed in"), true);
  // An answer that never came says nothing about the sign-in.
  assert.equal(await openAfterCheck("restarting"), true);
  assert.equal(await openAfterCheck("signed out"), false);
  assert.equal(checks, 4);
});

test("a device that left before its account was checked is not asked about again", async (t) => {
  const asked: ServerResponse[] = [];
  const req = await relayTo(t, (res) => asked.push(res));
  req.on("error", () => undefined);
  while (!asked.length) await sleep(10);
  req.destroy();
  await sleep(100);
  asked[0].end(signedIn);
  await sleep(100);
  t.mock.timers.tick(30_000);
  await sleep(200);
  assert.equal(asked.length, 1);
});
