// 달력의 회의를 묻고 승인받아 한 번만 들어가는 흐름을 진짜 서버로 확인한다. 본체 DB와 참가 서비스의 답만 정해 둔다.
// google을 붙여 부르면 승인할 회의가 본체 달력이 아니라 구글 캘린더에 있다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createServer, request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const google = process.argv[2] === "google";
const base = fs.mkdtempSync("/tmp/meeting-ask-");
const home = base + "/personal";
const account = "3f0a9a52-6f0e-4d0b-9f6e-0d2f6c1b7a11";
for (const dir of ["/personal", "/rakazo-core", "/app/ops", "/bin"])
  fs.mkdirSync(base + dir, { recursive: true });
fs.writeFileSync(home + "/rakazo-owner", account);
fs.writeFileSync(home + "/attendee.key", "fixture");
fs.writeFileSync(base + "/rakazo-core/compose.yaml", "");
// 곧 시작하는 회의 둘. 하나는 승인하고 하나는 답하지 않는다.
// 구글은 뒤에서 읽어 두고 다음 확인(55초 뒤) 때 쓴다.
const at = Date.now() + (google ? 75_000 : 12_000);
const link = "https://meet.google.com/abc-defg-hij";
const event = (id, title, at, notes) => ({
  ...{ id, at, end: null, titleFields: ["title"], placeIsText: true },
  cell: {
    ...{ table: "collection_records", rowId: id, owner: "c", space: "s" },
    value: JSON.stringify({ title, notes }),
  },
});
const core = {
  ...{ messages: [], runs: [], memory: [], broken: [], nearby: [] },
  upcoming: [
    ...(google ? [] : [event("a", "주간 회의", at, "참가: " + link)]),
    event("b", "답 없는 회의", at + 1, "https://meet.google.com/xyz-defg-hij"),
  ],
  google: google ? ["home/1"] : [],
};
const [start, end] = [at, at + 60_000].map((ms) => new Date(ms).toISOString());
const theirs = {
  ...{ connection: "home/1", id: "a", title: "주간 회의", start, end },
  ...{ allDay: false, notes: "", meeting: link, people: [] },
};
fs.writeFileSync(
  base + "/google.json",
  JSON.stringify({ events: [theirs], missed: false }),
);
fs.copyFileSync(
  "ops/google-calendar.mjs",
  base + "/app/ops/google-calendar.mjs",
);
fs.writeFileSync(base + "/core.json", JSON.stringify(core));
// 본체처럼, 시작한 일정은 다가오는 일정에서 빠진다.
const begun = { ...core, upcoming: [], started: core.upcoming };
fs.writeFileSync(base + "/begun.json", JSON.stringify(begun));
fs.writeFileSync(
  base + "/bin/docker",
  `#!/bin/sh\ncase "$*" in *readGoogleCalendars*) cat '${base}/google.json';; *"and TRUE"*) if [ $(date +%s) -gt ${Math.ceil(at / 1000)} ]; then cat '${base}/begun.json'; else cat '${base}/core.json'; fi;; *) echo null;; esac\n`,
  { mode: 0o755 },
);
const joined = [];
const recorder = createServer(async (req, res) => {
  const parts = [];
  for await (const part of req) parts.push(part);
  if (req.method === "POST" && req.url === "/api/v1/bots")
    joined.push({ at: Date.now(), ...JSON.parse(Buffer.concat(parts)) });
  const bot = { id: "bot_example", state: "waiting_room" };
  res.setHeader("Content-Type", "application/json");
  const list = req.url.startsWith("/api/v1/bots?");
  res.end(JSON.stringify(list ? { results: [] } : bot));
});
await new Promise((resolve) => recorder.listen(18492, "127.0.0.1", resolve));
let log = "";
const env = { AGENT_HOME: home, AGENT_APP: base + "/app", HOME: home };
env.PATH = base + "/bin:" + process.env.PATH;
const child = spawn(process.execPath, ["dist/server.mjs"], { env });
for (const out of [child.stdout, child.stderr])
  out.on("data", (d) => (log += d));
const headers = {
  Host: "127.0.0.1:18491",
  Origin: "http://127.0.0.1:18491",
  "X-Personal": "1",
  "X-Moa-Mobile": "1",
  "Content-Type": "application/json",
};
const today = (body) =>
  new Promise((resolve, reject) => {
    const socketPath = home + "/sockets/web.sock";
    const method = body ? "POST" : "GET";
    request({ socketPath, path: "/today", method, headers }, async (res) => {
      const parts = [];
      for await (const part of res) parts.push(part);
      const data = JSON.parse(Buffer.concat(parts));
      resolve({ status: res.statusCode, data });
    })
      .on("error", reject)
      .end(body && JSON.stringify(body));
  });
const until = async (check, seconds) => {
  for (let i = 0; i < seconds * 5; i++) {
    const value = await check();
    if (value) return value;
    await sleep(200);
  }
  assert.fail(log || "timeout");
};
const cards = async () =>
  (await today()).data.feed.filter((card) => card.kind === "attend");
try {
  await until(() => fs.existsSync(home + "/sockets/web.sock"), 10);
  const asked = await until(
    async () => {
      const found = await cards();
      return found.length === 2 && found;
    },
    google ? 65 : 8,
  );
  assert.ok(asked.every((card) => card.ask === "asked"));
  const mine = asked.find((card) => card.text.includes("주간 회의"));
  const silent = asked.find((card) => card !== mine);
  const join = { action: "attend", id: mine.id, to: "join" };
  // 두 번 눌러도 승인은 하나다.
  const answers = await Promise.all([today(join), today(join)]);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200],
  );
  assert.equal(joined.length, 0);
  await until(() => joined.length, 35);
  assert.ok(joined[0].at >= at);
  assert.equal(joined[0].meeting_url, link);
  assert.match(joined[0].bot_name, /녹화 중/);
  assert.equal(joined[0].transcription_settings.enabled, false);
  await until(async () => {
    const card = (await cards()).find(({ id }) => id === mine.id);
    return card?.ask === "done";
  }, 5);
  // 답하지 않은 회의는 시작한 뒤에 승인할 수 없다. 다음 확인이 한 번 더 돌아도 요청은 하나다.
  const late = await today({ ...join, id: silent.id });
  assert.notEqual(late.status, 200);
  assert.match(late.data.error, /이미 시작했거나/);
  await sleep(16_000);
  assert.equal(joined.length, 1);
  assert.ok(!log.includes("meet.google.com"), log);
  const where = google ? " from Google" : "";
  console.log(
    `PASS an approved meeting${where} is joined once, a silent one never`,
  );
} finally {
  child.kill();
  recorder.closeAllConnections();
  recorder.close();
  fs.rmSync(base, { recursive: true, force: true });
}
