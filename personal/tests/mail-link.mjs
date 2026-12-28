// 본체가 첨부를 받아 가는 소켓을 진짜 서버로 확인한다. 본체 DB와 메일 서버의 답만 정해 둔다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createServer, request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const base = fs.mkdtempSync("/tmp/mail-link-");
const home = base + "/personal";
const account = "3f0a9a52-6f0e-4d0b-9f6e-0d2f6c1b7a11";
const run = "cmxygldzk000f58amda8vconr";
const nextRun = "cmxygldzk000g58amda8vconr";
const password = "phoneOnlySecret";
for (const dir of ["/personal", "/rakazo-core", "/app/ops", "/bin"])
  fs.mkdirSync(base + dir, { recursive: true });
fs.writeFileSync(home + "/rakazo-owner", account);
fs.writeFileSync(base + "/rakazo-core/compose.yaml", "");
// 본체는 도는 실행 둘과 로그인이 끊긴 앱 하나를 안다.
fs.writeFileSync(
  base + "/bin/docker",
  `#!/bin/sh\ncase "$*" in *"as asked"*) case "$*" in *"r.id='${run}'"*) echo true;; *) echo false;; esac;; *"r.id='${run}'"*|*"r.id='${nextRun}'"*) echo '{"messages":[],"runs":[],"memory":[]}';; *"and TRUE"*) echo '{"broken":[{"id":"calendar","name":"Calendar","signedOut":true}]}';; *) echo null;; esac\n`,
  { mode: 0o755 },
);
fs.writeFileSync(
  base + "/app/ops/inbox.py",
  `import json, os, sys, time
asked = json.load(sys.stdin)
if os.path.exists("${base}/slow"): time.sleep(1.5)
files = [{"part": "2", "name": "계약서.pdf", "size": 9, "kind": "unsupported"}]
if os.path.exists("${base}/broken"): del files[0]["name"]
mail = {"sender": "a@example.com", "title": "자료", "excerpt": "확인"}
print(json.dumps({"data": "JVBERgD/"} if asked.get("whole") else [{**mail, "uid": "9", "validity": "7", "files": files}]))
`,
);
// 회의 참가 서비스의 답만 정해 둔다.
fs.writeFileSync(home + "/attendee.key", "fixture");
const joined = [];
const recorder = createServer(async (req, res) => {
  const parts = [];
  for await (const part of req) parts.push(part);
  const path = req.url.replace("/api/v1/bots", "");
  if (req.method === "POST" && !path)
    joined.push(JSON.parse(Buffer.concat(parts)));
  const bot = {
    id: "bot_example",
    state: path.endsWith("/leave") ? "leaving" : "waiting_room",
    recording_state: "not_started",
  };
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(path.startsWith("?") ? { results: [] } : bot));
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
const send = (socket, path, body) =>
  new Promise((resolve, reject) => {
    const socketPath = home + socket;
    request({ socketPath, path, method: "POST", headers }, async (res) => {
      const parts = [];
      for await (const part of res) parts.push(part);
      const data = Buffer.concat(parts);
      resolve({ status: res.statusCode, headers: res.headers, data });
    })
      .on("error", reject)
      .end(JSON.stringify(body));
  });
const today = (body) => send("/sockets/web.sock", "/today", body);
const link = (path, body) =>
  send("/assistant-link/context.sock", path, { account, run, ...body });
try {
  for (let i = 0; !fs.existsSync(home + "/assistant-link/context.sock"); i++) {
    assert.ok(i < 100, log);
    await sleep(100);
  }
  const mail = "example@naver.com";
  // 봇이 만든 비밀번호로 연결하면 서버가 암호화해 보관한다. 끝나면 폰에 두는 연결로 바꾼다.
  const connect = async (body, status = 200) => {
    const answer = await link("/mail", body);
    assert.equal(answer.status, status, String(answer.data));
    return JSON.parse(answer.data);
  };
  await connect({ action: "status", run: nextRun }, 403);
  const off = { connected: false, checks: true, mail: null };
  assert.deepEqual(await connect({ action: "status" }), off);
  await today({ action: "preferences", enabled: false });
  const made = { action: "connect", mail, password, startChecks: true };
  await connect({ ...made, mail: "example@example.com" }, 422);
  await sleep(3100);
  const on = { connected: true, checks: true, mail };
  assert.deepEqual(await connect(made), on);
  assert.match((await connect(made, 422)).problem, /잠시 후|기존 메일/);
  // 보관한 뒤 첫 메일을 정리하다 실패해도 연결은 된 것이다.
  await today({ action: "disconnectMail" });
  fs.writeFileSync(base + "/broken", "");
  await sleep(3100);
  assert.deepEqual(await connect(made), on);
  fs.rmSync(base + "/broken");
  assert.ok(fs.existsSync(home + "/data/mail.private"));
  await today({ action: "disconnectMail" });
  await sleep(3100);
  // 메일 서버를 확인하는 동안 연결을 끊으면 꺼 둔 자동 확인도 켜지 않는다.
  await today({ action: "preferences", enabled: false });
  fs.writeFileSync(base + "/slow", "");
  const stopped = connect(made);
  await sleep(500);
  await today({ action: "disconnectMail" });
  assert.deepEqual(await stopped, {
    connected: false,
    checks: false,
    mail: null,
  });
  fs.rmSync(base + "/slow");
  await today({ action: "preferences", enabled: true });
  await sleep(3100);
  const attach = { action: "attachMail", mail, password, keep: "phone" };
  assert.equal((await today(attach)).status, 200);
  const { guidance, data } = JSON.parse((await link("/turn")).data);
  assert.match(guidance, /^너는 이 사람을 오래 도운 개인 비서다/);
  assert.match(guidance, /open_mail_attachment/);
  const file = data.updates[0].files[0].id;

  // 대화에서 부탁한 만큼만 한 단계 움직이고, 화면도 같은 값을 본다.
  const move = (change, who) => link("/frequency", { change, ...who });
  for (const body of [await move("less"), await move("less")])
    assert.deepEqual(JSON.parse(body.data), {
      before: "보통",
      after: "적게",
      perDay: 1,
    });
  assert.equal((await move("more", { run: "x".repeat(25) })).status, 403);
  const chosen = JSON.parse((await today({ action: "hide", id: "-" })).data);
  assert.equal(chosen.frequency.value, "less");

  // 보낸 링크로 바로 참가하고, 다시 불러도 한 번만 들어간다.
  const meet = async (body, status = 200) => {
    const answer = await link("/meeting", body);
    assert.equal(answer.status, status, String(answer.data));
    return JSON.parse(answer.data);
  };
  const link1 = "https://meet.google.com/abc-defg-hij";
  assert.equal((await meet({ action: "status" })).meeting, null);
  assert.match((await meet({ action: "leave" }, 422)).problem, /참가 중인/);
  for (let i = 0; ; i++) {
    const first = await link("/meeting", { action: "join", link: link1 });
    if (first.status === 200) {
      assert.equal(JSON.parse(first.data).already, false);
      break;
    }
    assert.ok(i < 50, String(first.data));
    await sleep(100);
  }
  assert.equal((await meet({ action: "join", link: link1 })).already, true);
  assert.equal(joined.length, 1);
  assert.equal(joined[0].meeting_url, link1);
  assert.match(joined[0].bot_name, /녹화 중/);
  // 다른 회의의 링크에는 들어간 척하지 않는다.
  const link2 = "https://meet.google.com/xyz-defg-hij";
  const busy = await meet({ action: "join", link: link2 }, 422);
  assert.match(busy.problem, /이 링크로는 들어가지 않았어요/);
  await meet({ action: "leave" });
  const after = await meet({ action: "status" });
  assert.equal(after.meeting.status, "leaving");
  const leaving = await meet({ action: "join", link: link1 }, 422);
  assert.match(leaving.problem, /나오는 중/);
  assert.equal(joined.length, 1);
  const other = { action: "join", link: link1, run: "x".repeat(25) };
  assert.equal((await link("/meeting", other)).status, 403);

  // 대화에서 부탁한 할 일과 설정은 화면의 것과 같은 자료를 바꾼다.
  const plan = async (body, status = 200) => {
    const answer = await link("/plan", body);
    assert.equal(answer.status, status, String(answer.data));
    return JSON.parse(answer.data);
  };
  const milk = { action: "add_task", text: "우유 사기", due: "2026-12-30" };
  const { task } = await plan(milk);
  assert.equal((await plan(milk)).already, true);
  await plan({ action: "add_goal", text: "책 쓰기" });
  await plan({ action: "set_morning_briefing", hour: "7" });
  assert.match(
    (await plan({ action: "finish_task", id: "-" }, 422)).problem,
    /할 일/,
  );
  const turn = JSON.parse((await link("/turn")).data).data;
  assert.equal(turn.tasks[0].id, task.id);
  assert.equal(turn.settings.morningBriefingHour, "7");
  const [{ id }] = turn.goals;
  await plan({ action: "set_goal_progress", id, progress: 40 });
  await plan({ action: "finish_task", id: task.id });
  const screen = JSON.parse((await today({ action: "hide", id: "-" })).data);
  assert.deepEqual(
    [screen.tasks.map((t) => [t.title, t.done]), screen.goals[0].progress],
    [[["우유 사기", 1]], 40],
  );
  assert.equal(screen.morning, "7");
  const stranger = { ...milk, run: "x".repeat(25) };
  assert.equal((await link("/plan", stranger)).status, 403);

  let card;
  for (let i = 0; !card; i++) {
    assert.ok(i < 50, log);
    await sleep(100);
    const day = await today({ action: "linkChief", enabled: true });
    card = JSON.parse(day.data).feed.find((f) => f.kind === "connection")?.id;
  }

  // 폰이 신호를 받을 때마다 비밀번호를 빌려준다. 첫 첨부를 여는 동안 끊김 카드를 숨긴다.
  let lent = 0;
  let heard = "";
  const socketPath = home + "/sockets/web.sock";
  const phone = request({ socketPath, path: "/mail-events", headers });
  phone.on("error", () => {});
  phone.on("response", (events) => {
    events.on("error", () => {});
    events.on("data", async (chunk) => {
      heard += chunk;
      for (const [, id] of String(chunk).matchAll(/key:(\S+)/g)) {
        if (!lent++) await today({ action: "hide", id: card });
        void today({ action: "lendMail", request: id, password });
      }
    });
  });
  phone.end();
  const refused = [
    [{ run: "cmxygldzk000h58amda8vconr" }, 403],
    [{ account: "3f0a9a52-6f0e-4d0b-9f6e-0d2f6c1b7a12" }, 403],
    [{ file: "none" }, 422],
  ];
  for (const [change, status] of refused)
    assert.equal((await link("/file", { file, ...change })).status, status);
  assert.equal(lent, 0);

  // 찾지 못한 번호도 한 번으로 센다. 번갈아 불러도 실행마다 열 번째까지 열린다.
  for (let i = 0; i < 19; i++) {
    const opened = await link("/file", { file, run: i % 2 ? run : nextRun });
    assert.equal(opened.status, 200, String(opened.data));
    assert.deepEqual(opened.data, Buffer.from("%PDF\0\xff", "latin1"));
    const name = opened.headers["x-file-name"];
    assert.equal(decodeURIComponent(name), "계약서.pdf");
  }
  for (const id of [run, nextRun]) {
    const over = await link("/file", { file, run: id });
    assert.match(JSON.parse(over.data).problem, /10개까지/);
  }
  assert.equal(lent, 19);
  // 여는 동안 미룬 연결 신호는 끝나면 보낸다.
  assert.ok(heard.includes("connection:" + card), heard);
  assert.ok(heard.includes("connection:clear"), heard);
  await today({ action: "linkChief", enabled: false });
  assert.equal((await link("/file", { file, run: nextRun })).status, 403);
  assert.equal((await move("more", { run: nextRun })).status, 403);
  phone.destroy();

  assert.ok(!log.includes(password), "비밀번호가 로그에 남음");
  const all = { recursive: true, withFileTypes: true };
  for (const entry of fs.readdirSync(home, all)) {
    if (!entry.isFile()) continue;
    const stored = fs.readFileSync(entry.parentPath + "/" + entry.name);
    assert.ok(!stored.includes(password) && !stored.includes("%PDF"));
  }
  console.log("PASS attachments reach a running main-bot turn, none kept here");
} finally {
  child.kill();
  recorder.closeAllConnections();
  recorder.close();
  fs.rmSync(base, { recursive: true, force: true });
}
