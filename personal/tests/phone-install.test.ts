import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { apkFingerprint, PhoneDownload } from "../src/phone";
import { bindRakazo } from "../src/rakazo";

/** 파일이 여럿 든 작은 zip. */
function zip(files: Record<string, string>, pack: boolean) {
  const bodies: Buffer[] = [],
    list: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = pack ? deflateRawSync(text) : Buffer.from(text);
    const head = Buffer.alloc(30),
      entry = Buffer.alloc(46);
    head.write("PK\x03\x04", "latin1");
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(4, 28);
    entry.write("PK\x01\x02", "latin1");
    entry.writeUInt16LE(pack ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    const body = Buffer.concat([
      head,
      Buffer.from(name),
      Buffer.alloc(4),
      data,
    ]);
    bodies.push(body);
    list.push(entry, Buffer.from(name));
    at += body.length;
  }
  const end = Buffer.alloc(22),
    index = Buffer.concat(list);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, index, end]);
}
const runtime = "a1".repeat(20);

test("설치 파일에서 앱 지문을 읽고, 깨졌거나 없으면 없다고 한다", (t) => {
  const dir = mkdtempSync("/tmp/phone-install-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const apk = dir + "/Agent.apk";
  assert.equal(apkFingerprint(apk), null);
  for (const pack of [true, false]) {
    const data = zip(
      { "classes.dex": "code", "assets/fingerprint": runtime + "\n" },
      pack,
    );
    writeFileSync(apk, data);
    assert.equal(apkFingerprint(apk), runtime);
    // 올리는 중이라 잘린 파일
    writeFileSync(apk, data.subarray(0, data.length - 30));
    assert.equal(apkFingerprint(apk), null);
  }
  for (const name of ["classes.dex", "assets/fingerprint"]) {
    writeFileSync(apk, zip({ [name]: "code" }, true));
    assert.equal(apkFingerprint(apk), null);
  }
});

test("로그인한 주인의 폰만 새 설치 파일의 지문과 주소를 받는다", async (t) => {
  const dir = mkdtempSync("/tmp/phone-install-");
  writeFileSync(dir + "/owner", "alice");
  const apk = dir + "/Agent.apk";
  const core = createServer((req, res) => {
    const id =
      req.headers.authorization === "Bearer alice" ||
      req.headers.cookie === "login=alice"
        ? "alice"
        : "other";
    res.end(JSON.stringify({ user: { id }, session: { userId: id } }));
  }).listen(0, "127.0.0.1");
  await once(core, "listening");
  const host = "agent.example.org";
  const app = bindRakazo(
    { host: "127.0.0.1", port: 0, publicHost: host },
    dir + "/owner",
    () => assert.fail("개인 비서로 넘기지 않는다"),
    (core.address() as { port: number }).port,
    new PhoneDownload(host, apk, dir + "/installer-id"),
  );
  t.after(() => {
    for (const server of [core, app]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });
  if (!app.listening) await once(app, "listening");
  const { port } = app.address() as { port: number };
  const get = async (headers: Record<string, string>, method = "GET") => {
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/ext/moa/installer",
      method,
      headers: { host, ...headers },
    }).end();
    const [res] = await once(req, "response");
    let text = "";
    for await (const part of res) text += part;
    return { status: res.statusCode, text };
  };
  const phone = { "x-moa-mobile": "1", authorization: "Bearer alice" };
  assert.equal((await get(phone)).status, 404);
  writeFileSync(apk, zip({ "assets/fingerprint": runtime }, true));
  const found = await get(phone);
  assert.equal(found.status, 200);
  const { url, runtime: latest } = JSON.parse(found.text);
  assert.equal(latest, runtime);
  assert.match(
    url,
    /^https:\/\/agent\.example\.org\/install\/[0-9a-f-]{36}\/Agent\.apk$/,
  );
  for (const [headers, method] of [
    [{}],
    [{ ...phone, authorization: "Bearer guest" }],
    [phone, "POST"],
    [{ cookie: "login=alice" }],
  ] as [Record<string, string>, string?][])
    assert.equal((await get(headers, method)).status, 403);
});
