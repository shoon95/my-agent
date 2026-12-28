import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import test from "node:test";
import { PhoneDownload } from "../src/phone";
import { bindRakazo } from "../src/rakazo";

test("폰 앱은 로그인 없이 자기 지문에 맞는 새 화면만 받는다", async (t) => {
  const dir = mkdtempSync("/tmp/phone-update-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(dir + "/owner", "owner");
  const updates = dir + "/release/updates";
  mkdirSync(updates + "/assets", { recursive: true });
  const runtime = "a".repeat(40),
    asset = "b".repeat(64);
  const body = JSON.stringify({ id: "새 화면" });
  writeFileSync(
    `${updates}/${runtime}.json`,
    JSON.stringify({ body, signature: 'sig="c2ln"' }),
  );
  writeFileSync(`${updates}/assets/${asset}`, "code");
  const phone = new PhoneDownload(
    "agent.example.org",
    dir + "/release/Agent.apk",
    dir + "/installer-id",
  );
  const server = bindRakazo(
    { host: "127.0.0.1", port: 0, publicHost: "agent.example.org" },
    dir + "/owner",
    () => assert.fail("개인 비서로 넘기지 않는다"),
    1,
    phone,
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const get = async (path: string, version?: string, method = "GET") => {
    const req = request({
      host: "127.0.0.1",
      port: address.port,
      path,
      method,
      headers: {
        host: "agent.example.org",
        ...(version && { "expo-runtime-version": version }),
      },
    }).end();
    const [res] = await once(req, "response");
    let text = "";
    for await (const part of res) text += part;
    return { status: res.statusCode, headers: res.headers, text };
  };

  const found = await get("/app-update", runtime);
  assert.equal(found.status, 200);
  assert.equal(found.text, body);
  assert.equal(found.headers["expo-signature"], 'sig="c2ln"');
  assert.equal(found.headers["expo-protocol-version"], "1");
  assert.equal(found.headers["content-type"], "application/expo+json");
  assert.equal((await get("/app-update", runtime, "HEAD")).text, "");

  // 새로 깔아야 하는 앱에는 새 화면이 없다고 답한다.
  for (const other of [undefined, "c".repeat(40), "../" + runtime]) {
    const none = await get("/app-update", other);
    assert.equal(none.status, 204);
    assert.equal(none.headers["expo-protocol-version"], "1");
  }

  const code = await get("/app-update/assets/" + asset);
  assert.equal(code.text, "code");
  assert.match(code.headers["cache-control"], /immutable/);
  for (const path of [
    `/app-update/${runtime}.json`,
    `/app-update/assets/../${runtime}.json`,
    "/app-update/assets/" + "d".repeat(64),
    "/app-update/assets/",
    "/app-update/",
  ])
    assert.equal((await get(path)).status, 404, path);
});
