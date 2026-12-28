import "./core-helpers.test";
import "./core-text.test";
import "./frequency.test";
import "./google-calendar.test";
import { signals } from "./morning.test";
import "./mail-browser.test";
import "./meeting-asks.test";
import "./meeting-prep.test";
import "./naver-connect.test";
import "./overlaps.test";
import "./phone-update.test";
import "./phone-install.test";
import "./promises.test";
import "./signed-out.test";
import "./payments.test";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  forgetResearchOffer,
  setPublicOffers,
  publicGrant,
  prepareQuestion,
} from "../src/meeting-offers";
import { Store } from "../src/store";
import { checkCaptions, captionWindow } from "../src/live-meeting";
import { Attendee, requestInChat, uniqueHost } from "../src/attendee";
test("only fresh captions, private suggestion, one approval, no public route", async () => {
  const now = Date.now(),
    db = new Store(":memory:");
  const room = db.createMeeting("test", true, true, true);
  db.status(room, "joined");
  const rows = [
    { timestamp_ms: now - 200000, transcription: { transcript: "old" } },
    { timestamp_ms: now, transcription: { transcript: "new" } },
  ];
  assert.equal(captionWindow(rows, now), "new");
  const client = new Attendee("unused");
  client.api = async () => rows;
  assert.equal(await checkCaptions(db, client, room, "bot_test", now), true);
  const job = db.claim("server")!;
  assert.equal(job.kind, "listen");
  assert.equal(JSON.parse(job.request).captions, "new");
  assert.equal(db.finish(job.id, job.lease, "한국어 자막 지원"), null);
  const offer = db.one("SELECT * FROM messages WHERE role='offer'");
  assert.equal(
    await checkCaptions(db, client, room, "bot_test", now + 45000),
    false,
  );
  assert.equal(db.claim("server"), null);
  assert.throws(() => db.resolveOffer("home", offer.id, true));
  db.resolveOffer(room, offer.id, true);
  assert.throws(() => db.resolveOffer(room, offer.id, true));
  assert.equal(db.claim("mac"), null);
  const research = db.claim("server")!;
  assert.equal(research.request, "한국어 자막 지원");
  assert.equal(research.kind, "research");
  assert.equal(db.finish(research.id, research.lease, "result"), null);
  const key = db.enqueue(room, "listen", "{}");
  const after = db.claim("server")!;
  db.stopCaptions(room);
  db.finish(key, after.lease, "late");
  assert.equal(
    db.one("SELECT count(*) n FROM messages WHERE role='offer'").n,
    0,
  );
  db.db.close();
});
import {
  meetLink,
  approval,
  extension,
  botBody,
  observe,
  storageURL,
  review,
  nextReview,
} from "../src/domain";
const link = "https://meet.google.com/abc-defg-hij";
test("a recording in progress still allows chat drafts, without claiming another recording", () => {
  const db = new Store(":memory:");
  const a = db.create("first", "upload", "processing");
  const b = db.create("second", "meet", "processing");
  db.enqueue(a, "media");
  const first = db.claim("server")!;
  db.enqueue(b, "media");
  assert.equal(db.claim("server", Date.now(), true), null);
  db.enqueue(b, "draft", "prepare");
  const draft = db.claim("server", Date.now(), true)!;
  assert.equal(draft.kind, "draft");
  db.finish(draft.id, draft.lease, "draft");
  db.finish(first.id, first.lease, "notes");
  assert.equal(db.claim("server")!.room, b);
  db.db.close();
});
test("only canonical Meet links and express consent", () => {
  assert.equal(meetLink(link + "?authuser=2"), link);
  for (const s of [
    "https://meet.google.com.example.org/abc-defg-hij",
    link.replace("https", "http"),
    link.replace("meet", "x@meet"),
    "https://meet.google.com/",
  ])
    assert.throws(() => meetLink(s));
  for (const value of [undefined, null, "true", false])
    assert.throws(() => approval(value));
  const body = botBody(link, "one");
  assert.equal(body.transcription_settings.enabled, false);
  assert.equal(body.deduplication_key, "one");
  assert.ok(body.automatic_leave_settings.max_uptime_seconds <= 7200);
});
test("recording cannot be ready on a failed admission", () => {
  assert.equal(observe({ state: "waiting_room" }), "waiting");
  for (const recording_state of ["paused", "in_progress", undefined]) {
    assert.equal(observe({ state: "ended", recording_state }), "leaving");
  }
  assert.equal(observe({ state: "ended", recording_state: "failed" }), "ended");
  assert.equal(
    observe({ state: "ended", recording_state: "complete" }),
    "processing",
  );
  assert.equal(observe({ state: "fatal_error" }), "failed");
  assert.throws(() => extension("note.html"));
  assert.equal(extension("clip.MP4"), "mp4");
  assert.throws(() => storageURL("https://example.org/meetings/x"));
  assert.throws(() => storageURL("http://storage:8333/not-mine/x"));
  assert.equal(
    storageURL("http://storage:8333/meetings/file.mp4?abc=1"),
    "/meetings/file.mp4?abc=1",
  );
});
const msg = {
  id: "one",
  sender_uuid: "a",
  sender_name: "민지",
  text: "@비서 발표 초안 준비해",
  timestamp_ms: 1,
};
function publicRoom() {
  const db = new Store(":memory:"),
    room = db.createMeeting("test", true, false, true, true);
  db.write(
    "UPDATE rooms SET bot='bot_test',status='joined',checked=? WHERE id=?",
    Date.now(),
    room,
  );
  function listen(topic: string) {
    const id = db.enqueue(room, "listen");
    const job = db.claim("server")!;
    assert.equal(job.id, id);
    assert.ok(publicGrant(db, id));
    db.finish(id, job.lease, topic);
    return prepareQuestion(db, room, id);
  }
  return { db, room, listen };
}

function answer(db: Store, choice: string) {
  const j = db.claim("server")!;
  assert.equal(j.kind, "intent");
  db.finish(j.id, j.lease, choice, false, [], choice);
  return JSON.parse(j.request);
}
test("only a verified sender can answer a delivered question once, without a mention", () => {
  const { db, room, listen } = publicRoom(),
    q = listen("한국어 자막 지원")!;
  assert.doesNotMatch(q.line, /@비서|조사 1/);
  const reply = { ...msg, text: "응 그거 좀 찾아줘", timestamp_ms: Date.now() };
  db.ingest(room, [reply], "a");
  assert.equal(db.claim("server"), null);
  db.write("UPDATE offer_channels SET sent=attempted");
  db.ingest(
    room,
    [
      { ...reply, id: "guest", sender_uuid: "b", text: "고객명" },
      { ...reply, id: "stale", timestamp_ms: 1 },
    ],
    "a",
  );
  db.ingest(room, [{ ...reply, id: "unknown-host" }], null);
  assert.equal(db.claim("server"), null);
  const ok = { ...reply, id: "ok" };
  db.ingest(room, [ok, ok], "a");
  assert.equal(db.claim("mac"), null);
  assert.deepEqual(answer(db, "search"), {
    topic: "한국어 자막 지원",
    reply: reply.text,
    addressed: false,
    direct: false,
  });
  const job = db.claim("server")!;
  assert.equal(job.kind, "research");
  assert.equal(job.request, "한국어 자막 지원");
  assert.equal(job.context.sharedResearch, true);
  assert.equal(publicGrant(db, job.id).sender, "a");
  db.ingest(room, [ok], "a");
  assert.equal(db.claim("server"), null);
  assert.throws(() => db.resolveOffer(room, q.id, true));
  setPublicOffers(db, room, false);
  setPublicOffers(db, room, true);
  assert.ok(!publicGrant(db, job.id));
});
test("only a direct yes is sufficient and an independent addressed request still works", () => {
  for (const mode of [
    "direct",
    "guest",
    "correction",
    "revoked",
    "private",
    "draft",
    "unknown",
    "expired",
  ]) {
    const { db, room, listen } = publicRoom();
    listen("한국어 자막 지원");
    db.write("UPDATE offer_channels SET sent=attempted");
    const r = {
      ...msg,
      text: mode === "draft" ? msg.text : "응",
      timestamp_ms: Date.now(),
    };
    if (mode === "guest")
      db.ingest(
        room,
        [{ ...r, id: "guest", sender_uuid: "b", text: "다음 주 회의할까?" }],
        "a",
      );
    db.ingest(room, [r], "a");
    if (mode === "correction")
      db.ingest(
        room,
        [
          {
            ...r,
            id: "stop",
            text: "아냐, 됐어",
            timestamp_ms: r.timestamp_ms + 1,
          },
        ],
        "a",
      );
    if (mode === "revoked") {
      setPublicOffers(db, room, false);
      setPublicOffers(db, room, true);
    }
    if (mode === "expired")
      db.write("UPDATE offer_channels SET sent=sent-181000");
    const ctx = answer(
      db,
      mode === "draft"
        ? "request"
        : mode === "private"
          ? "private"
          : mode === "unknown"
            ? "invalid"
            : "agree",
    );
    assert.equal(ctx.direct, mode !== "guest");
    if (mode === "correction") answer(db, "decline");
    const j = db.claim("server");
    if (mode === "direct") assert.equal(j!.context.sharedResearch, true);
    else if (mode === "private") {
      assert.equal(j!.kind, "research");
      assert.ok(!j!.context.sharedResearch);
    } else if (mode === "draft") {
      assert.equal(j!.kind, "draft");
      assert.equal(j!.request, "발표 초안 준비해");
    } else assert.equal(j, null, mode);
  }
});
test("a bot echo is not a competing question and a classified mention cannot replay as a draft", () => {
  const { db, room, listen } = publicRoom();
  const question = listen("지원 자막 언어")!;
  db.write("UPDATE offer_channels SET sent=attempted");
  const event = { ...msg, text: "@비서 응", timestamp_ms: Date.now() };
  db.ingest(
    room,
    [{ ...event, id: "out", sender_uuid: "bot", text: question.line }, event],
    "a",
  );
  assert.equal(answer(db, "agree").direct, true);
  db.ingest(room, [event], "a");
  assert.equal(db.claim("server")!.kind, "research");
  assert.equal(db.claim("server"), null);
});
test("sensitive, repeated, expired and declined offers do not start research", () => {
  const { db, room, listen } = publicRoom();
  assert.equal(listen("연봉과 급여"), null);
  assert.equal(listen("example.org"), null);
  assert.ok(listen("자막 지원 언어"));
  db.write("UPDATE offer_channels SET sent=attempted");
  assert.equal(listen("접근성 설정"), null);
  const reply = { ...msg, timestamp_ms: Date.now(), text: "아냐 됐어" };
  db.write("UPDATE offer_channels SET sent=sent-181000");
  db.ingest(room, [reply], "a");
  assert.equal(db.claim("server"), null);
  db.write("UPDATE offer_channels SET sent=attempted");
  db.ingest(room, [{ ...reply, id: "decline" }], "a");
  answer(db, "decline");
  db.ingest(room, [{ ...reply, id: "late", text: "응" }], "a");
  assert.equal(db.claim("server"), null);
  assert.equal(
    db.one("SELECT count(*) n FROM messages WHERE role='skipped'").n,
    1,
  );
  const id = db.enqueue(room, "listen");
  db.stopCaptions(room);
  assert.ok(!publicGrant(db, id));
  assert.throws(() => setPublicOffers(db, room, true));
});
test("no chat action without approval, duplicates and identical names do not authorize others", () => {
  const s = new Store(":memory:"),
    r = s.create("회의", "meet", "joined");
  assert.equal(requestInChat({ ...msg, text: "오늘 일정" }), null);
  assert.equal(s.ingest(r, [msg, msg]), 1);
  assert.equal(s.claim("mac"), null);
  s.decide(r + "/one", "pair");
  assert.throws(() => s.decide(r + "/one", "approve"));
  s.ingest(r, [
    { ...msg, id: "duplicate-name", sender_uuid: "b" },
    { ...msg, id: "two" },
  ]);
  assert.equal(s.all("SELECT * FROM jobs").length, 2);
  assert.equal(s.all("SELECT * FROM inbox WHERE decision IS NULL").length, 1);
  const j = s.claim("mac")!;
  assert.equal(j.kind, "draft");
  assert.deepEqual(j.context, {});
  for (let i = 0; i < 20; i++) s.ingest(r, [{ ...msg, id: "m" + i }]);
  assert.equal(s.all("SELECT * FROM jobs").length, 9);
  const other = s.create("다른 회의", "meet", "joined");
  s.ingest(other, [msg]);
  assert.equal(s.all("SELECT * FROM jobs").length, 9);
});
test("single lease and idempotent completion, no cross-room context in follow-ups", () => {
  const s = new Store(":memory:");
  s.chat("home", "안녕");
  assert.throws(() => s.chat("home", "두 번째"));
  const j = s.claim("mac")!;
  assert.equal(s.claim("server"), null);
  assert.throws(() => s.finish(j.id, "wrong", "fake"));
  s.finish(j.id, j.lease, "답변");
  assert.throws(() => s.finish(j.id, j.lease, "duplicate"));
  const r = s.create("회의", "upload", "processing");
  s.enqueue(r, "media");
  const m = s.claim("mac")!;
  s.finish(m.id, m.lease, "자료");
  s.chat(r, "다시");
  const q = s.claim("server")!;
  assert.equal(q.context.notes, "자료");
  assert.ok(!JSON.stringify(q.context).includes("안녕"));
});
test("회의록이 나오면 결론이 안 난 안건을 조사할지 한 번만 묻고, 누르기 전에는 찾지 않는다", () => {
  const s = new Store(":memory:");
  const write = (kind: string, research: unknown) => {
    const room = s.create("주간 회의", kind, "processing");
    s.enqueue(room, "media");
    const job = s.claim("server")!;
    s.finish(job.id, job.lease, "요약", false, [], undefined, false, research);
    return room;
  };
  const rows = (room: string, role: string) =>
    s.all("SELECT id,text FROM messages WHERE room=? AND role=?", room, role);
  const topics = ["행사장 대관 요금", "https://a.test", "행사장 대관 요금", 3];
  const room = write("meet", [...topics, "우산 단체 주문 가격", "셋", "넷"]);
  assert.deepEqual(
    rows(room, "offer").map(({ text }) => text),
    ["행사장 대관 요금", "우산 단체 주문 가격", "셋"],
  );
  const [told, ...more] = rows("home", "assistant");
  assert.match(told.text, /‘행사장 대관 요금’.*조사해서 정리해 드릴까요\?/);
  assert.equal(more.length, 0);
  assert.equal(s.one("SELECT text FROM briefings").text, told.text);
  assert.equal(s.claim("server"), null);
  s.resolveOffer(room, rows(room, "offer")[0].id, true);
  assert.equal(s.claim("server")!.request, "행사장 대관 요금");
  // 연습용 회의와, 주제를 보내지 않는 옛 분석기의 회의록에는 묻지 않는다.
  for (const other of [write("sample", ["주제"]), write("upload", undefined)])
    assert.equal(rows(other, "offer").length, 0);
  assert.equal(rows("home", "assistant").length, 1);
  // 회의를 지우면 옮겨 적은 제목과 안건도 남지 않는다.
  s.write(
    "INSERT INTO briefings(id,text,at,kind) VALUES(?,'옛 카드',0,'suggestion')",
    "research/" + room,
  );
  forgetResearchOffer(s, room);
  assert.equal(rows("home", "assistant").length, 0);
  assert.equal(s.one("SELECT count(*) n FROM briefings").n, 0);
});
test("four daily checks KST, due only and no repeats", () => {
  const s = new Store(":memory:");
  const start = new Date("2026-12-20T00:00:01Z");
  let n = start;
  for (const at of [4, 8, 12, 0]) {
    n = new Date(nextReview(n));
    assert.equal(n.getUTCHours(), at);
  }
  assert.equal(
    review([{ title: "나중", due: "2030-01-01" }], "2026-12-20"),
    null,
  );
  s.write("INSERT INTO tasks VALUES('a','회의','2026-12-20',0,1)");
  s.write("UPDATE settings SET v='0'");
  assert.equal(s.review(start), true);
  assert.equal(s.review(new Date("2026-12-20T04:00:00Z")), false);
});
test("deleting room removes dependent records", () => {
  const s = new Store(":memory:"),
    r = s.create("room", "upload", "ready");
  s.chat(r, "질문");
  s.write("DELETE FROM rooms WHERE id=?", r);
  assert.equal(s.claim("server"), null);
  assert.equal(s.all("SELECT * FROM messages").length, 0);
});
test("proposed work is explicit, editable, scoped and saved once", () => {
  const s = new Store(":memory:");
  s.chat("home", "등록");
  const j = s.claim("server")!;
  s.finish(j.id, j.lease, "제안", false, [
    { title: "우산", due: "2026-02-30" },
    {},
  ]);
  assert.equal(s.tasks().length, 0);
  const proposal = s.one("SELECT * FROM suggestions");
  assert.equal(proposal.due, "");
  assert.throws(() => s.saveTask("확인", "", proposal.id, "other"));
  s.saveTask("우산 확인", "2026-12-23", proposal.id, "home");
  assert.equal(s.tasks()[0].title, "우산 확인");
  assert.throws(() => s.saveTask("우산 확인", "", proposal.id, "home"));
  assert.equal(s.tasks().length, 1);
});
test("host preapproval requires one unambiguous, unchanged host and is scoped to this admission", () => {
  const host = { is_host: true, uuid: "a" };
  assert.equal(uniqueHost({ results: [host] }), "a");
  for (const data of [
    null,
    [],
    { next: "next", results: [host] },
    [host, { ...host, uuid: "b" }],
    [{ ...host, is_the_bot: true }],
    [{ is_host: true, uuid: "" }],
  ]) {
    assert.equal(uniqueHost(data), null);
  }
  const s = new Store(":memory:"),
    r = s.createMeeting("테스트", true);
  s.status(r, "joined");
  s.ingest(r, [msg], "a");
  assert.equal(s.claim("mac")!.kind, "draft");
  s.ingest(r, [{ ...msg, id: "second", sender_uuid: "b" }], "a");
  s.ingest(r, [{ ...msg, id: "third" }], null);
  s.ingest(r, [{ ...msg, id: "fourth", sender_uuid: "b" }], "b");
  assert.equal(s.claim("mac"), null);
  s.disconnect(r);
  s.ingest(r, [{ ...msg, id: "fifth" }], "a");
  const other = s.createMeeting("테스트2", false);
  s.ingest(other, [msg], "a");
  assert.equal(s.claim("mac"), null);
});

import { meetingReply } from "../src/replies";
test("public text is separate from private work and unsafe proposals are silent", () => {
  const question = "발표 시간을 반으로 나누면 몇 분이야?";
  const answer = "각자 10분이에요.";
  assert.equal(meetingReply(question, "brief", answer), answer);
  const ack = meetingReply("발표 자료 준비해", "ack", "private data");
  assert.ok(ack && !ack.includes("private data"));
  for (const route of ["private", null, "share", "all", true])
    assert.equal(meetingReply(question, route, answer), null);
  for (const input of [
    "연봉 얘기",
    "비공개",
    "조용히 메모",
    "010-1234-5678",
    "a@example.org",
    "토\u200b큰",
    "비밀번호",
    "답장하지 마",
    "https://example.org",
  ]) {
    assert.equal(meetingReply(input, "ack", answer), null);
    assert.equal(meetingReply(question, "brief", input), null);
  }
  for (const line of [
    "",
    1234,
    "a".repeat(161),
    "line\nother",
    "@비서 반복",
    "＠비서",
    "site.example",
    "a\u202eb",
  ])
    assert.equal(meetingReply(question, "brief", line), null);
});
test("only live owner requests covered at receipt and completion can be posted once", () => {
  for (const mode of [
    "host",
    "pair",
    "unpair",
    "disable",
    "leave",
    "fail",
    "once",
    "other",
    "late",
    "expired",
    "changed",
  ]) {
    const s = new Store(":memory:"),
      r = s.createMeeting("회의", mode === "host", mode !== "late");
    s.status(r, "joined");
    s.write("UPDATE rooms SET bot='bot_test' WHERE id=?", r);
    if (mode === "expired")
      s.write("UPDATE reply_sessions SET enabled=0 WHERE room=?", r);
    const entry = {
      ...msg,
      timestamp_ms: Date.now() - (mode === "expired" ? 181000 : 0),
    };
    s.ingest(r, [entry], mode === "host" ? "a" : null);
    if (mode !== "host")
      s.decide(r + "/one", mode === "once" ? "approve" : "pair");
    const j = s.claim("mac")!;
    assert.deepEqual(j.context, {});
    if (mode === "unpair") s.disconnect(r);
    if (mode === "disable") {
      s.setReplies(r, false);
      s.setReplies(r, true);
    }
    if (mode === "late") s.setReplies(r, true);
    if (mode === "leave") s.status(r, "leaving");
    if (mode === "other" || mode === "changed") {
      s.ingest(r, [{ ...entry, id: "two", sender_uuid: "b" }]);
      s.decide(r + "/two", mode === "other" ? "approve" : "pair");
    }
    const result = s.finish(j.id, j.lease, "작업 완료", mode === "fail");
    assert.equal(
      result?.bot || null,
      ["pair", "host", "other"].includes(mode) ? "bot_test" : null,
      mode,
    );
    assert.throws(() => s.finish(j.id, j.lease, "재전송"));
    if (mode === "other") {
      const k = s.claim("mac")!;
      assert.equal(s.finish(k.id, k.lease, "제3자 요청"), null);
    }
    s.write("DELETE FROM rooms WHERE id=?", r);
    assert.equal(s.all("SELECT * FROM reply_jobs").length, 0);
    assert.equal(s.all("SELECT * FROM reply_sessions").length, 0);
    s.db.close();
  }
});

import { createServer, request } from "node:http";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { bindRakazo, appHost } from "../src/rakazo";
test("only verified accounts can open their own assistant, and only the owner manages login", async (t) => {
  const path = mkdtempSync("/tmp/core-test-");
  const server = createServer((req, res) => {
    if (req.url === "/api/auth/get-session?disableRefresh=true") {
      const answer = /^login=(\d+)$/.exec(req.headers.cookie ?? "");
      if (answer) return void res.writeHead(Number(answer[1])).end();
      const id =
        req.headers.cookie === "login=test"
          ? "owner"
          : req.headers.cookie === "login=second"
            ? "invited"
            : "guest";
      res.end(JSON.stringify({ session: { userId: id }, user: { id } }));
      return;
    }
    res.end("rakazo");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const socket = path + "/web.sock",
    file = path + "/owner";
  writeFileSync(file, "owner\n");
  const relay = bindRakazo(
    socket,
    file,
    (req, res) => {
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers.host, "127.0.0.1:18491");
      res.end(req.url);
    },
    addr.port,
    undefined,
    undefined,
    (id) =>
      id === "invited"
        ? (req, res) => {
            assert.equal(req.headers.cookie, undefined);
            res.end("own data");
          }
        : undefined,
  );
  t.after(() => {
    for (const srv of [server, relay]) {
      srv.closeAllConnections();
      srv.close();
    }
    rmSync(path, { recursive: true, force: true });
  });
  await once(relay, "listening");
  function visit(url: string, cookie = "", origin = "http://" + appHost) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath: socket,
          path: url,
          headers: { host: appHost, cookie, origin, authorization: "private" },
        },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () =>
            resolve(res.statusCode === 200 ? body : res.statusCode),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  }
  const page = "/ext/moa/state?room=example";
  assert.equal(await visit("/app"), "rakazo");
  writeFileSync(file, "guest\n");
  assert.equal(await visit(page, "login=other"), 403);
  rmSync(file);
  assert.equal(await visit(page, "login=test"), 403);
  writeFileSync(file, "owner\n");
  assert.equal(await visit(page), 403);
  assert.equal(await visit(page, "login=other"), 403);
  assert.equal(await visit(page + "&user=owner", "login=second"), "own data");
  assert.equal(await visit("/ext/moa/login-settings", "login=second"), 403);
  assert.equal(await visit("/ext/moa/installer", "login=second"), 403);
  assert.equal(await visit(page, "login=test", "https://wrong.example"), 403);
  assert.equal(await visit(page, "login=test"), "/state?room=example");
  // 본체가 거절하면 거절하고, 답하지 못하면 거절하지 않는다. 폰은 403을 받으면 알림 연결을 그만둔다.
  for (const [answer, passed] of [
    [401, 403],
    [403, 403],
    [429, 503],
    [500, 503],
  ])
    assert.equal(await visit(page, "login=" + answer), passed);
  server.closeAllConnections();
  await new Promise((closed) => server.close(closed));
  assert.equal(await visit(page, "login=test"), 503);
  assert.equal(await visit(page), 403);
});
test("HTTPS entry isolates phone bearer credentials from web cookies and other sites", async (t) => {
  const dir = mkdtempSync("/tmp/moa-public-");
  const owner = dir + "/owner";
  writeFileSync(owner, "alice");
  const api = createServer((req, res) => {
    if (req.url?.startsWith("/api/auth/")) {
      const id =
        req.headers.authorization === "Bearer alice" ||
        req.headers.cookie === "login=alice"
          ? "alice"
          : "other";
      res.end(JSON.stringify({ user: { id }, session: { userId: id } }));
      return;
    }
    if (req.url?.startsWith("/novnc/")) {
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers.authorization, undefined);
    }
    res.setHeader("Set-Cookie", "sid=test; HttpOnly; Path=/");
    res.end("test");
  }).listen(0, "127.0.0.1");
  await once(api, "listening");
  const address = api.address();
  assert.ok(address && typeof address !== "string");
  const host = "agent.example.org";
  const app = bindRakazo(
    { host: "127.0.0.1", port: 0, publicHost: host },
    owner,
    (req, res) => {
      assert.ok(!req.headers.cookie && !req.headers.authorization);
      res.end(req.url);
    },
    address.port,
  );
  t.after(() => {
    for (const server of [api, app]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });
  await once(app, "listening");
  const a = app.address();
  assert.ok(a && typeof a !== "string");
  const port = a.port;
  function visit(headers: Record<string, string>, path = "/ext/moa/state") {
    return new Promise<{
      code: number | undefined;
      cookie: string | undefined;
    }>((resolve, reject) => {
      const req = request(
        { hostname: "127.0.0.1", port, path, headers: { host, ...headers } },
        (res) => {
          res.resume();
          res.on("end", () =>
            resolve({
              code: res.statusCode,
              cookie: res.headers["set-cookie"]?.[0],
            }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  }
  const phone = { "x-moa-mobile": "1", authorization: "Bearer alice" };
  const browser = { origin: "https://" + host, cookie: "login=alice" };
  for (const h of [
    {},
    { ...phone, authorization: "Bearer guest", cookie: "login=alice" },
    { ...phone, origin: "https://malicious.test" },
    { ...phone, "sec-fetch-site": "same-origin" },
    { ...browser, host: appHost },
    { ...browser, origin: "http://" + host },
    { ...browser, "sec-fetch-site": "cross-site" },
  ])
    assert.equal((await visit(h)).code, 403);
  const isolated = {
    origin: "null",
    authorization: "Bearer guest",
    cookie: "login=alice",
  };
  const screen = "/novnc/session/control/1234.fake/view.js";
  for (const path of [screen, "/" + screen])
    assert.equal((await visit(isolated, path)).code, 200);
  for (const path of [
    "/ext/moa/state",
    "/rpc/health",
    screen + "/../../other",
    screen + "/%2e%2e/other",
    "//api/auth",
  ])
    assert.equal((await visit(isolated, path)).code, 403);
  assert.equal((await visit(phone)).code, 200);
  assert.equal((await visit(browser)).code, 200);
  assert.match((await visit({}, "/")).cookie ?? "", /HttpOnly.*Secure/);
});
import { PhoneDownload } from "../src/phone";
test("the same installer survives restarts, time and upgrades, without granting login", async (t) => {
  const dir = mkdtempSync("/tmp/phone-test-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const apk = dir + "/Agent.apk",
    key = dir + "/installer-id";
  const create = () => new PhoneDownload("agent.example.org", apk, key);
  let phone = create();
  assert.equal(phone.issue(), null);
  writeFileSync(apk, "one");
  const first = phone.issue()!;
  assert.deepEqual(Object.keys(first), ["url"]);
  assert.match(
    first.url,
    /^https:\/\/agent\.example\.org\/install\/[0-9a-f-]{36}\/Agent\.apk$/,
  );
  const path = new URL(first.url).pathname;
  const server = createServer((req, res) =>
    phone.serve(req.url!, res, req.method === "HEAD"),
  ).listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const read = (p = path, method = "GET") =>
    fetch("http://127.0.0.1:" + addr.port + p, { method });
  assert.equal(await (await read()).text(), "one");
  t.mock.timers.tick(365 * 86400000);
  phone = create();
  assert.deepEqual(phone.issue(), first);
  writeFileSync(apk, "two!");
  const result = await read();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("set-cookie"), null);
  assert.equal(
    result.headers.get("content-type"),
    "application/vnd.android.package-archive",
  );
  assert.equal(await result.text(), "two!");
  const head = await read(path, "HEAD");
  assert.equal(head.headers.get("content-length"), "4");
  assert.equal(await head.text(), "");
  for (const other of [
    path + "?other",
    path + "/",
    path.replace("Agent.apk", "installer-id"),
    "/install/Agent.apk",
  ])
    assert.equal((await read(other)).status, 404);
  rmSync(key);
  assert.equal((await read()).status, 404);
  assert.notEqual(phone.issue()!.url, first.url);
  assert.equal((await read()).status, 404);
});
import { loginSettings } from "../src/login-settings";
import { validateLogin } from "../../packages/core/src/account/personal-login";

test("account changes never trust client flags and consume a Mac grant only for the local owner", async (t) => {
  const dir = mkdtempSync("/tmp/login-settings-"),
    file = dir + "/owner",
    socket = dir + "/local.sock";
  const token = "a".repeat(64);
  writeFileSync(file, "owner");
  writeFileSync(dir + "/mac-login-grant", token);
  const backend = createServer((req, res) => {
    const id =
      req.headers.cookie?.includes("login=owner") ||
      req.headers.authorization === "Bearer owner"
        ? "owner"
        : "other";
    res.end(
      JSON.stringify({
        session: { id: "real", userId: id },
        user: { id, email: "old@example.org" },
      }),
    );
  }).listen(0, "127.0.0.1");
  await once(backend, "listening");
  const address = backend.address();
  assert.ok(address && typeof address !== "string");
  let attempts = 0;
  const settings = loginSettings(dir, async (data) => {
    attempts++;
    assert.equal(data.owner, "owner");
    assert.equal(data.before, "old@example.org");
    assert.equal(data.session, "real");
    if (!data.macAuthorized && data.current !== "current")
      return { error: "current" };
    return { ok: true, email: data.email };
  });
  const fallback = () =>
    assert.fail("account handler must not proxy credentials elsewhere");
  const local = bindRakazo(
    socket,
    file,
    fallback,
    address.port,
    undefined,
    settings,
  );
  const host = "account.example.org";
  const publicServer = bindRakazo(
    { host: "127.0.0.1", port: 0, publicHost: host },
    file,
    fallback,
    address.port,
    undefined,
    settings,
  );
  await once(publicServer, "listening");
  const addr = publicServer.address();
  assert.ok(addr && typeof addr !== "string");
  const remote = { hostname: "127.0.0.1", port: addr.port };
  t.after(() => {
    for (const server of [local, publicServer, backend]) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });
  function post(
    external: boolean,
    headers: Record<string, string>,
    current = "",
  ) {
    return new Promise<number>((resolve, reject) => {
      const req = request(
        {
          ...(external ? remote : { socketPath: socket }),
          method: "POST",
          path: "/ext/moa/login-settings",
          headers: {
            host: external ? host : appHost,
            "x-personal": "1",
            "content-type": "application/json",
            cookie: "login=owner; owner_setup=" + token,
            ...headers,
          },
        },
        (r) => {
          r.resume();
          r.on("end", () => resolve(r.statusCode!));
        },
      );
      req.on("error", reject);
      req.end(
        JSON.stringify({
          email: "new@example.org",
          password: "new-password",
          current,
          macAuthorized: true,
          owner: "attacker",
          session: "spoofed",
          before: "attacker@example.org",
        }),
      );
    });
  }
  function navigate(
    changes: Record<string, string> = {},
    path = "/ext/moa/login-settings/open",
    external = false,
    method = "GET",
  ) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          ...(external ? remote : { socketPath: socket }),
          method,
          path,
          headers: {
            host: external ? host : appHost,
            "sec-fetch-site": "same-site",
            "sec-fetch-mode": "navigate",
            cookie: "login=owner; owner_setup=" + token,
            ...changes,
          },
        },
        (r) => {
          let body = "";
          r.on("data", (chunk) => (body += chunk));
          r.on("end", () => resolve({ status: r.statusCode!, body }));
        },
      );
      req.on("error", reject);
      req.end();
    });
  }
  // A Chrome navigation from the launcher's ephemeral port is same-site.
  // The only response allowed in that context contains a fixed local link.
  for (const site of ["same-site", "none"]) {
    const landing = await navigate({ "sec-fetch-site": site });
    assert.equal(landing.status, 200);
    assert.ok(landing.body.includes('content="0;url=/ext/moa/#account"'));
    assert.ok(
      !landing.body.includes(token) &&
        !landing.body.includes("old@example.org"),
    );
  }
  for (const headers of [
    { cookie: "login=owner" },
    { cookie: "login=other; owner_setup=" + token },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-mode": "cors" },
    { origin: "https://foreign.example.org" },
  ] as Record<string, string>[])
    assert.equal((await navigate(headers)).status, 403);
  assert.equal((await navigate({}, undefined, true)).status, 403);
  assert.equal((await navigate({}, undefined, false, "POST")).status, 403);
  for (const path of [
    "/ext/moa/",
    "/ext/moa/state",
    "/ext/moa/login-settings",
    "/ext/moa/login-settings/open?next=other",
  ]) {
    assert.equal((await navigate({}, path)).status, 403);
  }
  const check = await navigate(
    { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" },
    "/ext/moa/login-settings",
  );
  assert.equal(check.status, 200);
  assert.equal(JSON.parse(check.body).trusted, true);
  const origin = "http://" + appHost;
  assert.equal(await post(false, {}), 403);
  assert.equal(
    await post(false, { origin, cookie: "login=other; owner_setup=" + token }),
    403,
  );
  assert.equal(await post(true, { origin: "https://" + host }), 403);
  assert.equal(
    await post(true, { "x-moa-mobile": "1", authorization: "Bearer owner" }),
    403,
  );
  assert.equal(
    await post(false, { origin: "https://foreign.example.org" }),
    403,
  );
  assert.equal(attempts, 0);
  assert.equal(await post(false, { origin }), 200);
  assert.equal((await navigate()).status, 403);
  assert.equal(await post(false, { origin }), 403);
  assert.equal(
    await post(
      true,
      { "x-moa-mobile": "1", authorization: "Bearer owner" },
      "current",
    ),
    200,
  );
  for (let i = 0; i < 5; i++)
    assert.equal(await post(false, { origin }, "incorrect"), 400);
  assert.equal(await post(false, { origin }, "current"), 429);
  assert.equal(attempts, 7);
});

test("the two login forms handle email, password limits and confirmation consistently", () => {
  assert.equal(
    validateLogin("a@example.org", "12345678", "12345678"),
    undefined,
  );
  assert.equal(
    validateLogin("a@example.org", "1234567", "1234567"),
    "password",
  );
  assert.equal(
    validateLogin("a@example.org", "12345678", "12345679"),
    "mismatch",
  );
  assert.equal(validateLogin("name", "12345678", "12345678"), "email");
});
import {
  planAction,
  dashboard,
  mailNotice,
  reviewWithMail,
  runPlanner,
} from "../src/planner";
import { wake } from "../src/settings";
test("Seoul planner coalesces changes, respects worker scope, remembers a suggestion and limits follow-up depth", () => {
  const db = new Store(":memory:"),
    now = Date.now();
  planAction(db, { action: "goal", text: "스터디" }, now);
  const goal = dashboard(db, now).goals[0];
  assert.throws(() =>
    planAction(db, { action: "progress", id: goal.id, value: 110 }),
  );
  planAction(db, { action: "progress", id: goal.id, value: 30 }, now + 1500);
  assert.equal(runPlanner(db, false, now + 1999), false);
  assert.equal(runPlanner(db, false, now + 2000), true);
  assert.equal(db.claim("mac"), null);
  const job = db.claim("server")!;
  assert.equal(job.kind, "brief");
  assert.equal(JSON.parse(job.request).goals[0].progress, 30);
  const result = JSON.stringify({
    note: "발표 연습 문제를 준비했어요.",
    later: "발표 자료",
    minutes: 20,
  });
  db.finish(job.id, job.lease, result);
  assert.equal(dashboard(db).feed.length, 1);
  const follow = dashboard(db).followups[0];
  assert.equal(follow.automatic, 1);
  wake(db, now + 3000);
  assert.equal(runPlanner(db, false, now + 5500), false);
  assert.equal(db.claim("server"), null);
  assert.equal(runPlanner(db, false, follow.at), true);
  const revisit = db.claim("server")!;
  assert.deepEqual(JSON.parse(revisit.request).review, ["발표 자료"]);
  db.finish(revisit.id, revisit.lease, result);
  assert.equal(dashboard(db).followups.length, 0);
  assert.equal(dashboard(db).feed.length, 2);
  const note = dashboard(db).feed.find((f) => f.kind === "suggestion");
  planAction(db, { action: "hide", id: note.id });
  assert.equal(dashboard(db).feed.length, 1);
  assert.equal(db.one("SELECT count(*) n FROM reply_jobs").n, 0);
  db.db.close();
});
test("disabling review clears queued work and automatic reminders while keeping personal reminders", () => {
  const db = new Store(":memory:"),
    now = Date.now();
  planAction(
    db,
    { action: "preferences", enabled: true, text: "휴가 계획" },
    now,
  );
  runPlanner(db, true, now);
  const job = db.claim("server")!;
  db.finish(
    job.id,
    job.lease,
    JSON.stringify({ note: "", later: "휴가 확인", minutes: 30 }),
  );
  const at = now + 16 * 60000;
  planAction(db, { action: "later", at, text: "내 예약" }, now);
  assert.equal(dashboard(db).followups.length, 2);
  runPlanner(db, true, now + 1000);
  const running = db.claim("server")!;
  planAction(
    db,
    { action: "preferences", enabled: false, text: "" },
    now + 2000,
  );
  assert.throws(() => db.finish(running.id, running.lease, '{"note":"late"}'));
  assert.equal(dashboard(db).followups.length, 1);
  assert.equal(runPlanner(db, true, at), true);
  assert.equal(db.claim("server"), null);
  assert.equal(dashboard(db).feed[0].text, "내 예약");
  assert.equal(dashboard(db).feed.length, 1);
  db.db.close();
});
test("followups enforce dates and count, and the dashboard uses the Korean calendar", () => {
  const db = new Store(":memory:"),
    now = Date.parse("2026-12-20T15:00:00Z");
  const later = (text: string, delta: number) =>
    planAction(db, { action: "later", at: now + delta, text }, now);
  assert.equal(dashboard(db, now).today, "2026-12-21");
  assert.ok(dashboard(db, now).holidays.some((h) => h.date === "2027-01-01"));
  assert.throws(() => later("too soon", 899999));
  assert.throws(() => later("too late", 30 * 86400000 + 1));
  for (let i = 0; i < 10; i++) later(String(i), 900000);
  assert.throws(() => later("overflow", 900000));
  planAction(db, { action: "cancelLater", id: dashboard(db).followups[0].id });
  assert.equal(dashboard(db).followups.length, 9);
  later("end", 30 * 86400000);
  db.db.close();
});
test("no context stays silent and malformed model responses never become a displayed suggestion", () => {
  const db = new Store(":memory:");
  assert.equal(runPlanner(db, true), false);
  planAction(db, { action: "preferences", enabled: true, text: "시험" });
  assert.ok(runPlanner(db, true));
  const job = db.claim("server")!;
  db.finish(job.id, job.lease, "not json");
  assert.equal(dashboard(db).feed.length, 0);
  assert.equal(dashboard(db).work[0].state, "retry");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const next = db.claim("server", Date.now() + 600000)!;
    assert.equal(next.id, job.id);
    assert.equal(next.attempt, attempt);
    assert.notEqual(next.lease, job.lease);
    db.finish(next.id, next.lease, "not json");
  }
  assert.equal(dashboard(db).feed[0].kind, "error");
  assert.equal(dashboard(db).followups.length, 0);
  db.db.close();
});

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { LoginRefused, Mailbox, deviceInput } from "../src/sources";
import {
  outageRule,
  phoneSignals,
  settleApps,
  settleQuiet,
} from "../src/notices";
import {
  acceptActivity,
  activity,
  readCore,
  signedOutMessage,
} from "../src/activity";
import { chiefContext, pruneTransient, recoverFailed } from "../src/continuity";

test("private signals are bounded, deduplicated and distinct from permanent preferences", async (t) => {
  const a = new Store(":memory:"),
    b = new Store(":memory:");
  t.after(() => {
    a.db.close();
    b.db.close();
  });
  const signal = {
    kind: "notification",
    label: "테스트",
    text: "배송 지연 내일 14:30",
  };
  deviceInput(a, signal);
  deviceInput(a, signal);
  for (const text of [
    "배송 지연 123456",
    "결제 예정",
    "회의 취소 원문",
    "일정 취소 26:90",
  ])
    assert.throws(() => deviceInput(a, { ...signal, text }));
  assert.throws(() =>
    deviceInput(a, { kind: "sms", label: "문자", text: "인증 번호 123456" }),
  );
  assert.equal(dashboard(a).inputs.length, 1);
  assert.equal(chiefContext(b).updates.length, 0);
  planAction(a, { action: "memory", text: "회의 전 30분 준비" });
  planAction(b, { action: "memory", text: "다른 선호" });
  assert.equal(chiefContext(a).saved[0].body, "회의 전 30분 준비");
  assert.equal(chiefContext(b).saved[0].body, "다른 선호");
  for (const text of [
    "현관 비밀번호: 2580*",
    "주민번호 000101-3000008",
    "API key: 9f8e7d6c5b4a39281706",
  ])
    assert.throws(
      () => planAction(a, { action: "memory", text }),
      (error: Error) =>
        /금고/.test(error.message) &&
        !/2580|3000008|9f8e/.test(error.message),
    );
  planAction(b, { action: "memory", text: "여권번호 M12345678" });
  assert.equal(chiefContext(a).saved.length, 1);
  assert.equal(chiefContext(b).saved.length, 2);
  planAction(a, { action: "linkChief", enabled: false });
  assert.equal(dashboard(a).linkChief, false);
  assert.equal(dashboard(b).linkChief, true);
  pruneTransient(a, Date.now() + 4 * 86400000);
  assert.deepEqual(
    dashboard(a).inputs.map((r) => r.kind),
    ["memory"],
  );
  planAction(a, { action: "forget", id: dashboard(a).inputs[0].id });
  assert.deepEqual(chiefContext(a).saved, []);
  assert.equal(await readCore(".", ".", "invalid"), null);
});

test("a core run is looked up by its cuid, and nothing else reaches the query", async (t) => {
  const dir = mkdtempSync("/tmp/assistant-core-");
  const { PATH } = process.env;
  t.after(() => {
    process.env.PATH = PATH;
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(dir + "/rakazo-core");
  writeFileSync(dir + "/rakazo-core/compose.yaml", "");
  writeFileSync(
    dir + "/docker",
    `#!/bin/sh\nprintf '%s' "$*" > ${dir}/query\necho '{"messages":[],"runs":[],"memory":[]}'\n`,
    { mode: 0o755 },
  );
  process.env.PATH = dir + ":" + PATH;
  const account = "00000000-0000-4000-8000-000000000001";
  const read = (run: string) => readCore(dir + "/personal", ".", account, run);
  assert.ok(await read("cmxygldzk000f58amda8vconr"));
  assert.match(
    readFileSync(dir + "/query", "utf8"),
    /r\.id='cmxygldzk000f58amda8vconr'/,
  );
  for (const run of ["", "short", "cmxygldzk000f58amda8v' or '1'='1"])
    assert.equal(await read(run), null);
});

test("interrupted work survives reopening, invalid output is retried, late delivery cannot duplicate it", (t) => {
  const dir = mkdtempSync("/tmp/assistant-retry-");
  const path = dir + "/data.sqlite";
  let db = new Store(path);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  planAction(db, { action: "prepare", text: "면접 연습지" });
  const first = db.claim("server")!;
  db.finish(first.id, first.lease, "unavailable", true, [], undefined, true);
  assert.equal(db.claim("server"), null);
  assert.equal(dashboard(db).work[0].state, "retry");
  db.db.close();
  db = new Store(path);
  const again = db.claim("server", Date.now() + 16000)!;
  assert.equal(again.attempt, 1);
  assert.throws(() => db.finish(first.id, first.lease, "duplicate"));
  db.finish(
    again.id,
    again.lease,
    JSON.stringify({ title: "연습", body: "미완료", checked: false }),
  );
  assert.equal(dashboard(db).items.length, 0);
  assert.equal(db.claim("server", Date.now() + 70000, false, true), null);
  const last = db.claim("server", Date.now() + 70000)!;
  assert.equal(last.attempt, 2);
  const ready = JSON.stringify({
    title: "연습",
    body: "요구사항 확인 후 실패 처리, 중복 방지와 재시도 조건을 발표한다.",
    checked: true,
  });
  db.finish(last.id, last.lease, ready);
  assert.throws(() => db.finish(last.id, last.lease, ready));
  assert.equal(dashboard(db).items.length, 1);
  assert.equal(dashboard(db).work[0].state, "done");
  assert.equal(db.all("select * from job_attempts").length, 0);
  assert.equal(
    db.all("select * from messages where role='assistant'").length,
    1,
  );
});

test("revoked context is not copied into a resumed job and public research never receives it", (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  planAction(db, { action: "memory", text: "PRIVATE_ENTRY" });
  planAction(db, { action: "prepare", text: "제안서" });
  const j = db.claim("server")!;
  assert.match(j.request, /PRIVATE_ENTRY/);
  db.finish(j.id, j.lease, "fail", true);
  assert.equal(dashboard(db).work[0].state, "paused");
  assert.doesNotMatch(
    db.one("select request from work_log").request,
    /PRIVATE_ENTRY/,
  );
  planAction(db, { action: "forget", id: dashboard(db).inputs[0].id });
  planAction(db, { action: "resumeWork", id: j.id });
  const resumed = db.claim("server")!;
  assert.doesNotMatch(resumed.request, /PRIVATE_ENTRY/);
  planAction(db, { action: "stopWork", id: resumed.id });
  assert.throws(() => db.finish(resumed.id, resumed.lease, "stale"));
  assert.throws(() =>
    planAction(db, { action: "newsTopic", text: "user@example.test" }),
  );
  planAction(db, { action: "memory", text: "PRIVATE_ENTRY" });
  planAction(db, { action: "newsTopic", text: "코틀린 업데이트" });
  const search = db.claim("server")!;
  assert.equal(search.request, "코틀린 업데이트");
  assert.deepEqual(search.context, {});
  planAction(db, { action: "newsTopic", text: "" });
  assert.throws(() => db.finish(search.id, search.lease, "stale"));
});

test("only recent unsuperseded user failures trigger a single private recovery", (t) => {
  const db = new Store(":memory:"),
    now = Date.now();
  t.after(() => db.db.close());
  assert.equal(recoverFailed(db, now), false);
  const failure = {
    id: "id",
    title: "요약 준비",
    bot: "Chief",
    status: "failed",
    at: now + 10,
    kind: "user",
    thread: "t",
    botId: "b",
    spaceId: "s",
    groupId: null,
  };
  acceptActivity(db, { runs: [failure] }, now);
  assert.equal(recoverFailed(db, now + 300), false);
  assert.equal(recoverFailed(db, now + 65000), true);
  const job = db.claim("server")!;
  assert.equal(job.kind, "prepare");
  assert.equal(JSON.parse(job.request).recovery, true);
  planAction(db, { action: "stopWork", id: job.id });
  assert.equal(recoverFailed(db, now + 67000), false);
  acceptActivity(
    db,
    {
      runs: [
        { ...failure, id: "other" },
        { ...failure, status: "completed", at: now + 80000 },
      ],
    },
    now + 81000,
  );
  assert.equal(recoverFailed(db, now + 85000), false);
  assert.equal(dashboard(db).attention.length, 0);
  assert.equal(activity(db, now + 250000).runs.length, 0);
  assert.equal(acceptActivity(db, null, now + 250000), true);
});

test("mail preview has no password in SQLite and disconnect fences in-flight imports", async (t) => {
  const db = new Store(":memory:"),
    dir = mkdtempSync("/tmp/agent-mail-");
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const previews = [
    {
      sender: "sender@example.test",
      title: "약속",
      excerpt: "목요일 오전 회의",
    },
    { sender: "other@example.test", title: "인증번호", excerpt: "123456" },
  ];
  const unboundMailbox = new Mailbox(db, dir, "", "fake", async () =>
    assert.fail("소유자 등록 전에는 메일을 읽으면 안 됩니다."),
  );
  await assert.rejects(
    unboundMailbox.check({
      action: "attachMail",
      mail: "example@naver.com",
      password: "mockPassword",
    }),
    /소유자 연결/,
  );
  assert.equal(unboundMailbox.status().connected, false);
  const m = new Mailbox(
    db,
    dir,
    "member-1",
    "fake",
    async () => previews.slice(),
    () => assert.fail("서버 보관 연결은 폰에 묻지 않습니다."),
  );
  const password = "notARealSecret";
  await m.check({ action: "attachMail", mail: "example@naver.com", password });
  assert.equal(m.status().connected, true);
  assert.equal(m.status().keeper, "server");
  assert.equal(statSync(dir + "/mail.key").mode & 0o777, 0o600);
  assert.equal(readFileSync(dir + "/mail.private").includes(password), false);
  assert.equal(dashboard(db).inputs.length, 1);
  assert.doesNotMatch(JSON.stringify(dashboard(db)), /123456|notARealSecret/);
  const other = new Mailbox(db, dir, "other", "fake", async () => previews);
  await assert.rejects(other.check());
  const restarted = new Mailbox(db, dir, "member-1", "fake", async (_, c) => {
    assert.equal(c.password, password);
    return previews.slice();
  });
  const pending = restarted.check();
  restarted.disconnect();
  await pending;
  assert.equal(restarted.status().connected, false);
  assert.equal(dashboard(db).inputs.length, 0);
});

test("forgetting input invalidates leased private material and prevents stale writes", (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  deviceInput(db, { kind: "notification", label: "쇼핑", text: "배송 지연" });
  planAction(db, { action: "prepare", text: "내일 준비할 일" });
  const job = db.claim("server")!;
  assert.match(job.request, /배송 지연/);
  planAction(db, { action: "forget", id: dashboard(db).inputs[0].id });
  assert.throws(() => db.finish(job.id, job.lease, "stale"));
  const fresh = db.claim("server")!;
  assert.doesNotMatch(fresh.request, /배송 지연/);
  assert.notEqual(job.lease, fresh.lease);
});
test("prepared materials, suggestions and follow-up ideas are saved together without duplicate cards", (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  planAction(db, { action: "goal", text: "스터디 발표 연습" });
  const value = JSON.stringify({
    note: "수요일에 연습하면 돼요",
    later: "",
    minutes: 0,
    title: "발표",
    document: "질문과 답변을 준비하고 첫 문장부터 연습해요.",
    ideaTitle: "추가 연습",
    idea: "내일 오전 면접관처럼 질문 두 개를 연습하세요.",
  });
  for (let i = 0; i < 2; i++) {
    runPlanner(db, true);
    const job = db.claim("server")!;
    db.finish(job.id, job.lease, value);
  }
  assert.deepEqual(
    dashboard(db)
      .items.map((r) => r.kind)
      .sort(),
    ["draft", "idea"],
  );
  assert.equal(dashboard(db).feed.length, 1);
  assert.equal(chiefContext(db).documents.length, 1);
  assert.equal(db.all("SELECT * FROM reply_jobs").length, 0);
});

test("scheduled assessment includes fresh mail on the first pass even with an overlapping tick", async (t) => {
  // 9, 13, 17, 21시 직전에는 맨 아래 확인이 다음 정기 확인을 실제로 돌린다.
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-22T10:00:00+09:00"),
  });
  const db = new Store(":memory:"),
    dir = mkdtempSync("/tmp/mail-review-");
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Mailbox(db, dir, "member", "fake", async () => []).check({
    action: "attachMail",
    mail: "example@naver.com",
    password: "notARealSecret",
  });
  let release!: () => void;
  const arrival = new Promise<void>((resolve) => {
    release = resolve;
  });
  let checks = 0;
  const mailbox = new Mailbox(db, dir, "member", "fake", async () => {
    checks++;
    await arrival;
    return [
      {
        sender: "sender@example.test",
        title: "회의 시간 변경",
        excerpt: "내일 오후 3시까지 회신 부탁드립니다.",
      },
    ];
  });
  const now = Date.now();
  db.write("UPDATE settings SET v=? WHERE k='review'", String(now));
  const pending = reviewWithMail(db, mailbox, now);
  assert.equal(mailbox.status().busy, true);
  assert.equal(await reviewWithMail(db, mailbox, now + 15000), false);
  assert.equal(db.claim("server"), null);
  release();
  assert.equal(await pending, true);
  assert.equal(checks, 1);
  const job = db.claim("server")!;
  assert.equal(job.kind, "brief");
  const input = JSON.parse(job.request);
  assert.equal(input.updates.length, 1);
  assert.equal(input.updates[0].kind, "mail");
  assert.match(input.updates[0].body, /3시까지/);
  db.finish(
    job.id,
    job.lease,
    JSON.stringify({
      note: "회의 변경 요청이 왔어요. 내일 오후 3시까지 답장하세요.",
      importantMail: 1,
      later: "",
      minutes: 0,
    }),
  );
  const said = dashboard(db).feed.filter((card) => card.kind !== "notice");
  assert.equal(said.length, 1);
  assert.match(
    db.one(
      "SELECT text FROM messages WHERE room='home' AND source=?",
      "brief/" + job.id,
    ).text,
    /회의 변경/,
  );
  assert.equal(mailNotice(db), job.id);
  const { planSchema, saveBrief } = await import("../src/planner");
  const more = (id: string, selection: unknown, request: string) =>
    saveBrief(
      db,
      { id, request },
      JSON.stringify({
        note: id,
        later: "",
        minutes: 0,
        importantMail: selection,
      }),
      false,
    );
  more("another-briefing", 1, job.request);
  more("bad-index", 999, job.request);
  more("untrusted-index", "1", job.request);
  const original = JSON.parse(job.request);
  more(
    "not-mail",
    1,
    JSON.stringify({
      ...original,
      updates: [{ ...original.updates[0], kind: "sms" }],
    }),
  );
  assert.equal(mailNotice(db), job.id);
  assert.equal(db.all("SELECT * FROM mail_notices").length, 1);
  assert.equal(mailNotice(db, Date.now() + 86400001), null);
  // 메일 연결을 해제해 알림 기록이 사라져도 비서의 제안으로 다시 울리지 않는다.
  // 제안으로 저장하던 때의 카드는 서버를 켤 때 메일 카드로 바뀐다.
  assert.equal(
    db.one("SELECT kind FROM briefings WHERE id=?", job.id).kind,
    "mail",
  );
  db.write("UPDATE briefings SET kind='suggestion' WHERE id=?", job.id);
  for (const statement of planSchema) db.write(statement);
  const told = db.all("SELECT * FROM mail_notices");
  db.write("DELETE FROM mail_notices");
  db.write("DELETE FROM briefings WHERE kind='suggestion'");
  assert.ok(db.one("SELECT 1 FROM briefings WHERE id=?", job.id));
  assert.deepEqual(
    phoneSignals(db, false).find(([kind]) => kind === "suggestion:"),
    ["suggestion:", null],
  );
  for (const { source, briefing, created } of told)
    db.write("INSERT INTO mail_notices VALUES (?,?,?)", source, briefing, created);
  planAction(db, { action: "hide", id: job.id });
  assert.equal(mailNotice(db), null);
  assert.equal(await reviewWithMail(db, mailbox, now + 45000), false);
  assert.equal(db.claim("server"), null);
  assert.equal(checks, 1);
});

test("disabled reviews never touch mail, and a mail outage cannot suppress a due review", async (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  let checks = 0;
  const status = { busy: false, connected: true, last: 0, error: "" };
  const mailbox = {
    version: 0,
    status: () => ({ ...status, keeper: "server" as const }),
    check: async () => {
      checks++;
      throw Error("unavailable");
    },
  };
  const now = Date.now();
  db.write("UPDATE settings SET v='0' WHERE k='review'");
  planAction(db, { action: "preferences", enabled: false, text: "" }, now);
  await reviewWithMail(db, mailbox, now);
  assert.equal(checks, 0);
  planAction(
    db,
    { action: "preferences", enabled: true, text: "회의 준비" },
    now,
  );
  db.write("UPDATE settings SET v='0' WHERE k='review'");
  await reviewWithMail(db, mailbox, now + 100);
  assert.equal(checks, 1);
  assert.equal(db.claim("server")?.kind, "brief");
});

// 폰 보관 연결을 실제 파일 DB로 만든다. asked에는 폰에 보낸 신호가 순서대로 쌓인다.
async function phoneMailbox(t: TestContext, wait?: number) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const dir = mkdtempSync("/tmp/agent-phone-mail-"),
    db = new Store(dir + "/personal.sqlite");
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const asked: string[] = [],
    used: string[] = [];
  const mailbox = new Mailbox(
    db,
    dir,
    "member",
    "fake",
    async (_, c) => {
      used.push(c.mail + " " + c.password);
      return [
        {
          sender: "sender@example.test",
          title: "회의 시간 변경 " + used.length,
          excerpt: "내일 오후 3시까지 회신 부탁드립니다.",
        },
      ];
    },
    (request) => asked.push(request),
    wait,
  );
  await mailbox.check({
    action: "attachMail",
    mail: "example@naver.com",
    password: phonePassword,
    keep: "phone",
  });
  const rest = () => t.mock.timers.tick(3000);
  rest();
  // 정기 확인 시각이 되게 한다.
  const due = () => {
    rest();
    db.write("UPDATE settings SET v='0' WHERE k='review'");
    return reviewWithMail(db, mailbox);
  };
  return { db, dir, mailbox, asked, used, rest, due };
}
const phonePassword = "phoneOnlySecret";

test("phone-kept mail stores only the address and never the password", async (t) => {
  const { db, dir, mailbox, asked, used, rest, due } = await phoneMailbox(t);
  assert.equal(mailbox.status().connected, true);
  assert.equal(mailbox.status().keeper, "phone");
  await mailbox.check({ action: "checkMail", password: phonePassword });
  assert.deepEqual(asked, []);
  const review = due();
  mailbox.lend({ request: asked[0], password: phonePassword });
  await review;
  assert.deepEqual(used, Array(3).fill("example@naver.com " + phonePassword));
  // 네이버가 거절한 경우에도 오류 기록에 남지 않아야 한다.
  rest();
  const refused = new Mailbox(db, dir, "member", "fake", async (_, c) => {
    throw Error("login " + c.password);
  });
  await assert.rejects(
    refused.check({ action: "checkMail", password: phonePassword }),
    (e: Error) => !e.message.includes(phonePassword),
  );
  assert.ok(refused.status().error);
  assert.equal(existsSync(dir + "/mail.private"), false);
  assert.equal(existsSync(dir + "/mail.key"), false);
  const files = readdirSync(dir).map((name) => readFileSync(dir + "/" + name));
  assert.ok(files.some((f) => f.includes("example@naver.com")));
  assert.ok(files.every((f) => !f.includes(phonePassword)));
});

test("an unknown keeper is refused instead of saving the password on the server", async (t) => {
  const db = new Store(":memory:"),
    dir = mkdtempSync("/tmp/agent-mail-keeper-");
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const mailbox = new Mailbox(db, dir, "member", "fake", async () => []);
  await assert.rejects(
    mailbox.check({
      action: "attachMail",
      mail: "example@naver.com",
      password: phonePassword,
      keep: "Phone",
    }),
    /보관할 곳/,
  );
  assert.equal(mailbox.status().keeper, null);
  assert.deepEqual(readdirSync(dir), []);
});

test("a scheduled check borrows the password from the phone exactly once", async (t) => {
  const { db, mailbox, asked, used, due } = await phoneMailbox(t);
  const review = due();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const password = phonePassword;
  assert.throws(
    () => mailbox.lend({ request: crypto.randomUUID(), password }),
    /끝난 요청/,
  );
  assert.throws(() => mailbox.lend({ request: asked[0], password: "short" }));
  assert.equal(mailbox.status().busy, true);
  assert.equal(used.length, 1);
  mailbox.lend({ request: asked[0], password });
  assert.throws(
    () => mailbox.lend({ request: asked[0], password }),
    /끝난 요청/,
  );
  assert.equal(await review, true);
  assert.equal(used.length, 2);
  assert.equal(mailbox.status().busy, false);
  const input = JSON.parse(db.claim("server")!.request);
  assert.ok(input.updates.some((u: { body: string }) => /변경 2/.test(u.body)));
});

test("an absent phone only delays the review and gets one catch-up per missed check", async (t) => {
  const { db, mailbox, asked, used, rest, due } = await phoneMailbox(t, 20);
  const told: string[] = [];
  const reconnect = () => mailbox.phoneConnected((id) => told.push(id));
  // 놓친 확인이 없으면 연결만으로 폰에 묻지 않는다.
  assert.equal(await reconnect(), false);
  const missed = due();
  // 기다리는 동안 다시 연결된 폰은 같은 번호를 받는다.
  assert.equal(await reconnect(), false);
  assert.deepEqual(told, asked);
  assert.equal(await missed, true);
  assert.equal(db.claim("server")?.kind, "brief");
  assert.match(mailbox.status().error, /폰이 연결되면/);
  assert.throws(
    () => mailbox.lend({ request: asked[0], password: phonePassword }),
    /끝난 요청/,
  );
  rest();
  // 비밀번호가 없는 폰이 먼저 연결돼도, 맡은 폰이 돌아왔을 때 다시 확인한다.
  assert.equal(await mailbox.phoneConnected(() => {}, false), false);
  assert.equal(asked.length, 1);
  const again = reconnect();
  assert.equal(asked.length, 2);
  mailbox.lend({ request: asked[1], password: phonePassword });
  assert.equal(await again, true);
  assert.equal(used.length, 2);
  assert.equal(mailbox.status().error, "");
  // 다시 확인도 놓치면 다음 정기 확인까지 더 묻지 않는다.
  await due();
  rest();
  assert.equal(await reconnect(), true);
  rest();
  assert.equal(await reconnect(), false);
  assert.equal(asked.length, 4);
  // 직접 누른 확인은 놓쳐도 다시 하지 않는다.
  await assert.rejects(mailbox.check({ action: "checkMail" }), /폰이 연결되면/);
  rest();
  assert.equal(await reconnect(), false);
  assert.equal(asked.length, 5);
  // 놓친 뒤 자동 제안을 끄면 메일을 확인하지 않는다.
  await due();
  planAction(db, { action: "preferences", enabled: false, text: "" });
  rest();
  assert.equal(await reconnect(), false);
  assert.equal(asked.length, 6);
  assert.equal(used.length, 2);
});

test("disconnecting ends the pending phone request and rejects a late answer", async (t) => {
  const { db, mailbox, asked, used, rest } = await phoneMailbox(t);
  const pending = assert.rejects(
    mailbox.check({ action: "checkMail" }),
    /연결을 해제/,
  );
  mailbox.disconnect();
  assert.throws(
    () => mailbox.lend({ request: asked[0], password: phonePassword }),
    /끝난 요청/,
  );
  await pending;
  assert.equal(used.length, 1);
  assert.deepEqual(mailbox.status(), {
    connected: false,
    keeper: null,
    busy: false,
    last: 0,
    error: "",
  });
  assert.equal(
    db.one("SELECT count(*) n FROM settings WHERE k LIKE 'mail%'").n,
    0,
  );
  rest();
  assert.equal(
    await mailbox.phoneConnected(() => assert.fail("끝난 요청을 알림")),
    false,
  );
});

const outageCards = (db: Store) =>
  dashboard(db).feed.filter((f) => f.kind === "connection");
const outageSignal = (db: Store) => phoneSignals(db, true)[1][1];

test("a refused login is announced once per outage, across retries and restarts", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const dir = mkdtempSync("/tmp/agent-mail-outage-");
  let db = new Store(dir + "/personal.sqlite");
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // 앞에서부터 하나씩 꺼내 쓴다. true면 로그인을 거절한다.
  const refusals: boolean[] = [];
  const open = () =>
    new Mailbox(
      db,
      dir,
      "member",
      "fake",
      async () => {
        if (refusals.shift()) throw new LoginRefused("거절");
        return [];
      },
      undefined,
      undefined,
      0,
    );
  let mailbox = open();
  const check = async (...next: boolean[]) => {
    t.mock.timers.tick(3000);
    refusals.push(...next);
    await mailbox.check().catch(() => {});
    assert.equal(refusals.length, 0);
  };
  const attach = {
    action: "attachMail",
    mail: "example@naver.com",
    password: "notARealSecret",
  };
  refusals.push(true);
  await assert.rejects(mailbox.check(attach), /거절/);
  assert.deepEqual(outageCards(db), []);
  t.mock.timers.tick(3000);
  await mailbox.check(attach);
  await check(true, false);
  assert.deepEqual(outageCards(db), []);
  assert.equal(outageSignal(db), null);
  await check(true, true);
  const [card] = outageCards(db);
  assert.equal(outageSignal(db), card.id);
  assert.match(card.id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  // 알린 뒤에는 한 번만 시도한다.
  await check(true);
  db.db.close();
  db = new Store(dir + "/personal.sqlite");
  mailbox = open();
  await check(true);
  assert.deepEqual(outageCards(db), [card]);
  // 카드를 숨겨도 같은 끊김은 다시 알리지 않는다.
  planAction(db, { action: "hide", id: card.id });
  await check(true);
  assert.equal(outageSignal(db), null);
  await check(false);
  assert.equal(
    db.one("SELECT 1 FROM briefings WHERE kind='connection'"),
    undefined,
  );
  await check(true, true);
  assert.notEqual(outageSignal(db), card.id);
  assert.equal(outageCards(db).length, 1);
  // 잘못 넣은 검색어나 비밀번호는 메일 서버에 닿기 전의 일이라 끊김이 아니다.
  await check(false);
  t.mock.timers.tick(3000);
  for (const wrong of [{ query: " " }, { password: "짧음" }])
    await assert.rejects(mailbox.check(wrong), { message: /^(?!잠시 후)/ });
  assert.equal(db.one("SELECT 1 FROM outages"), undefined);
  assert.equal(mailbox.status().error, "");
  await check(true, true);
  mailbox.disconnect();
  assert.deepEqual(outageCards(db), []);
  assert.equal(db.one("SELECT 1 FROM outages"), undefined);
});

test("an absent phone is announced only after a day and clears when it returns", async (t) => {
  const { db, mailbox, asked, rest, due } = await phoneMailbox(t, 20);
  await due();
  t.mock.timers.tick(outageRule.patience - 3001);
  await due();
  assert.deepEqual(outageCards(db), []);
  await due();
  assert.equal(outageCards(db).length, 1);
  rest();
  const back = mailbox.phoneConnected(() => {});
  assert.equal(mailbox.status().busy, true);
  mailbox.lend({ request: asked.at(-1), password: phonePassword });
  await back;
  assert.deepEqual(outageCards(db), []);
});

test("nothing new reaches the phone in quiet hours, and it all arrives when they end", (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  settleApps(db, [{ id: "a", name: "앱 a", signedOut: true }]);
  const id = outageSignal(db);
  const at = (time: string) => phoneSignals(db, true, new Date(time));
  const night = "2026-12-22T17:00:00Z",
    morning = "2026-12-22T22:00:00Z";
  const quiet = { start: 23 * 60, end: 7 * 60, timezone: "Asia/Seoul" };
  const held = signals(),
    sent = signals(["connection:", id]);
  settleQuiet(db, { quiet: null });
  assert.deepEqual(at(night), sent);
  settleQuiet(db, { quiet });
  assert.deepEqual(at(night), held);
  assert.deepEqual(at(morning), sent);
  // 본체가 답하지 않아도 정해 둔 시간을 지킨다.
  settleQuiet(db, null);
  assert.deepEqual(at(night), held);
  // 다시 연결했다는 신호는 조용한 시간에도 보내 알림을 거둔다.
  settleApps(db, []);
  assert.deepEqual(at(night), signals(["connection:", null]));
});

test("signed-out apps are announced once each and the phone hears only an id", (t) => {
  const db = new Store(":memory:");
  t.after(() => db.db.close());
  const app = (id: string, signedOut = true) => ({
    id,
    name: "앱 " + id,
    signedOut,
  });
  const now = Date.now();
  assert.equal(settleApps(db, [app("a", false)], now), false);
  assert.equal(settleApps(db, [app("a")], now), true);
  const first = outageSignal(db);
  assert.equal(settleApps(db, [app("a")], now + 1), false);
  assert.equal(settleApps(db, [app("a", false)], now + 2), false);
  assert.equal(settleApps(db, [app("a"), app("b")], now + 3), true);
  assert.deepEqual(
    outageCards(db).map((f) => f.text.slice(0, 3)),
    ["앱 b", "앱 a"],
  );
  assert.notEqual(outageSignal(db), first);
  assert.equal(settleApps(db, [app("a")], now + 4), true);
  assert.equal(outageSignal(db), first);
  assert.deepEqual(phoneSignals(db, true), signals(["connection:", first]));
  assert.deepEqual(phoneSignals(db, false), signals());
  // 본체가 답하지 않은 것은 다시 연결된 것이 아니다.
  assert.equal(settleApps(db, undefined, now + 5), false);
  assert.equal(outageSignal(db), first);
  assert.equal(settleApps(db, [], now + 5), true);
  assert.equal(outageSignal(db), null);
  // 본체가 이 문장을 바꾸면 끊긴 앱을 찾지 못한다. signedOutMessage도 함께 고친다.
  assert.ok(
    readFileSync(
      "../packages/adapters/src/mcp/oauth/mcp-oauth-errors.ts",
      "utf8",
    ).includes('super("' + signedOutMessage),
  );
});

// 첨부가 있는 메일 한 통을 연결해 둔다. 여는 요청에는 답을 정해 둔 진짜 python 프로세스가 답한다.
async function mailWithFiles(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const dir = mkdtempSync("/tmp/agent-mail-files-"),
    db = new Store(dir + "/personal.sqlite");
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const script = dir + "/inbox.py";
  const answer = (value: unknown) =>
    writeFileSync(
      script,
      `import sys\nopen(sys.argv[0] + '.asked', 'a').write(sys.stdin.read() + '\\n')\nprint(${JSON.stringify(JSON.stringify(value))})`,
    );
  writeFileSync(script + ".asked", "");
  const requests = () => {
    const lines = readFileSync(script + ".asked", "utf8").split("\n");
    return lines.filter(Boolean).map((line) => JSON.parse(line));
  };
  const mail = { sender: "a@example.com", title: "자료", excerpt: "확인" };
  const files = [
    { part: "2", name: "견적서.txt", size: 2049, kind: "text" },
    { part: "3", name: "제안서.pdf", size: 10, kind: "unsupported" },
    { part: "4", name: "기록.log", size: 9_000_000, kind: "big" },
  ];
  const at = Date.UTC(2026, 11, 22);
  const listed = { ...mail, uid: "901", validity: "77", at, files };
  let rows: (typeof mail)[] = [listed];
  const asked: string[] = [];
  const mailbox = new Mailbox(
    db,
    dir,
    "member",
    script,
    async () => rows.slice(),
    (request) => asked.push(request),
    50,
  );
  const password = phonePassword;
  const attach = async (mail: string) => {
    t.mock.timers.tick(3000);
    await mailbox.check({
      action: "attachMail",
      mail,
      password,
      keep: "phone",
    });
  };
  const check = async (next: (typeof mail)[]) => {
    rows = next;
    t.mock.timers.tick(3000);
    await mailbox.check({ action: "checkMail", password });
  };
  // 봇이 보는 첨부 목록.
  const seen = () => chiefContext(db).updates.flatMap((u) => u.files ?? []);
  // 첨부 하나를 열고, 폰이 비밀번호를 빌려준다.
  const open = (id: string, whole = false) => {
    const opening = mailbox.open(id, whole);
    mailbox.lend({ request: asked.at(-1), password });
    return opening;
  };
  await attach("example@naver.com");
  const tools = { answer, requests, asked, attach, check, seen, open };
  return { db, dir, mailbox, mail, listed, ...tools };
}

test("the bot sees attachment names and the chosen one is read with a password lent for that request", async (t) => {
  const m = await mailWithFiles(t);
  const [quote, pdf, log] = m.seen();
  const receivedKST = "2026-12-22 09:00:00";
  const name = "견적서.txt";
  const { id } = quote;
  assert.deepEqual({ ...quote }, { id, name, size: "3KB", receivedKST });
  assert.deepEqual([pdf.size, log.size], ["1KB", "8790KB"]);
  await assert.rejects(m.mailbox.open(pdf.id), /제안서.*읽지 못하는 형식/);
  await assert.rejects(m.mailbox.open(log.id), /기록.*너무 커서/);
  for (const id of ["none", undefined, "' OR 1=1 --"])
    await assert.rejects(m.mailbox.open(id), /찾지 못했어요/);
  assert.deepEqual([m.asked, m.requests()], [[], []]);

  m.answer({ text: "합계 책상 3개", cut: false });
  const opening = m.open(quote.id);
  await assert.rejects(m.mailbox.open(quote.id), /확인 중/);
  const opened = { name, receivedKST, text: "합계 책상 3개", cut: false };
  assert.deepEqual(await opening, opened);
  const account = { mail: "example@naver.com", password: phonePassword };
  const mail = { uid: "901", validity: "77", file: m.listed.files[0] };
  assert.deepEqual(m.requests(), [{ ...account, ...mail }]);
  // 5MB 사진은 base64로 6.7MB다.
  m.answer({ image: "A".repeat(6_700_000) });
  assert.equal(Object(await m.open(quote.id)).image.length, 6_700_000);
  for (const name of readdirSync(m.dir)) {
    if (name.startsWith("inbox.py")) continue;
    const stored = readFileSync(m.dir + "/" + name);
    assert.ok(!stored.includes(phonePassword) && !stored.includes("책상"));
  }
  // 폰이 답하지 않으면 메일 서버에 가지 않는다.
  await assert.rejects(m.mailbox.open(quote.id), /앱을 연 뒤 다시/);
  assert.equal(m.mailbox.status().busy, false);
  writeFileSync(m.dir + "/inbox.py", "import sys; sys.exit(2)");
  await assert.rejects(m.open(quote.id), LoginRefused);
  // 열지 못한 것은 대화에서만 답한다. 끊김으로 세지 않고, 놓친 정기 확인도 아니다.
  const failed = "k IN ('mailError','mailMissed') OR (SELECT 1 FROM outages)";
  assert.equal(m.db.one("SELECT 1 FROM settings WHERE " + failed), undefined);
});

test("the main bot gets PDF and Office files whole, and what its computer cannot read is refused before the phone is asked", async (t) => {
  const m = await mailWithFiles(t);
  const limit = 25 * 1024 * 1024;
  const files = [
    { name: "계획.HWP", size: 10 },
    { name: "양식.hwpx", size: 10 },
    { name: "설치.exe", size: 10 },
    { name: "사진첩.pdf", size: limit + 1 },
    { name: "보고서.PDF", size: limit },
    { name: "기록.log", size: 9_000_000, kind: "big" },
  ].map((file, i) => ({ part: `${i + 2}`, kind: "unsupported", ...file }));
  m.db.write("DELETE FROM mail_files");
  const mail = { ...m.listed, files };
  await m.check([mail]);
  const id = (name: string) => m.seen().find((f) => f.name === name)!.id;
  for (const [name, reason] of [
    ["계획.HWP", /한글 파일을 읽는 도구가 없어요/],
    ["양식.hwpx", /한글 파일을 읽는 도구가 없어요/],
    ["설치.exe", /읽지 못하는 형식.*docx/],
    ["사진첩.pdf", /25MB까지/],
  ] as const)
    await assert.rejects(m.mailbox.open(id(name), true), reason);
  assert.deepEqual([m.asked, m.requests()], [[], []]);

  // 25MB는 base64로 34,952,536자다.
  for (const [name, length] of [
    ["보고서.PDF", 34_952_536],
    ["기록.log", 4],
  ] as const) {
    m.answer({ data: "A".repeat(length) });
    const opened = Object(await m.open(id(name), true));
    assert.deepEqual([opened.name, opened.data.length], [name, length]);
    assert.equal(m.requests().at(-1).whole, true);
  }
  // 개인 대화에서 여는 형식은 그대로다.
  await assert.rejects(m.mailbox.open(id("보고서.PDF")), /읽지 못하는 형식/);
});

test("attachments of another account, another connection or a forgotten mail cannot be read", async (t) => {
  const m = await mailWithFiles(t);
  const [{ id }] = m.seen();
  const other = new Store(":memory:");
  t.after(() => other.db.close());
  other.write("INSERT INTO settings VALUES('mailPhone','other@naver.com')");
  const theirs = new Mailbox(other, m.dir, "other", "fake");
  await assert.rejects(theirs.open(id), /찾지 못했어요/);
  // 읽는 사이에 연결을 바꾸면 받은 내용을 넘기지 않는다.
  m.answer({ text: "늦게 온 내용", cut: false });
  const late = assert.rejects(m.open(id), /찾지 못했어요/);
  m.mailbox.disconnect();
  await late;
  assert.equal(m.db.one("SELECT count(*) n FROM mail_files").n, 0);
  await m.attach("second@naver.com");
  assert.equal(m.seen()[0].name, "견적서.txt");
  await assert.rejects(m.mailbox.open(id), /찾지 못했어요/);
  const [mail] = dashboard(m.db).inputs;
  // 읽는 사이에 메일을 지워도 마찬가지다.
  const forgotten = assert.rejects(m.open(m.seen()[0].id), /찾지 못했어요/);
  planAction(m.db, { action: "forget", id: mail.id });
  await forgotten;
  await m.check([m.listed]);
  assert.deepEqual([dashboard(m.db).inputs, m.seen()], [[], []]);
});

test("the same words mailed again list every attachment by arrival, newest first", async (t) => {
  const m = await mailWithFiles(t);
  m.db.write("DELETE FROM mail_files");
  // 전 버전은 첨부 없이 보낸 사람, 제목, 미리보기로만 번호를 정했다. 그대로여야 겹치지 않는다.
  const id = createHash("sha256").update(JSON.stringify(m.mail)).digest("hex");
  const sent = (day: number, uid: string, count = 1) => {
    const files = Array.from({ length: count }, (_, i) => {
      return { ...m.listed.files[0], part: `${i + 2}`, name: `매출${i}.csv` };
    });
    return { ...m.listed, uid, at: Date.UTC(2026, 11, day), files };
  };
  const shown = () =>
    m.seen().map((f) => f.name + " " + f.receivedKST.slice(8, 10));
  const more = () => chiefContext(m.db).updates[0].moreFiles;
  const three = ["매출0.csv 22", "매출0.csv 21", "매출0.csv 20"];
  await m.check([sent(22, "922"), sent(21, "921"), sent(20, "920")]);
  assert.deepEqual([shown(), more()], [three, undefined]);
  assert.equal(m.db.one("SELECT group_concat(id) id FROM inputs").id, id);
  // 옮겼다 되돌린 메일은 번호만 바뀐다. 열 수 없는 옛 번호는 남지 않는다.
  await m.check([sent(21, "930"), sent(22, "922")]);
  assert.deepEqual(shown(), three);
  m.answer({ text: "", cut: false });
  await m.open(m.seen()[1].id);
  assert.equal(m.requests()[0].uid, "930");
  // 같은 초에 온 메일이 둘 다 있으면 첨부도 둘 다 남는다.
  await m.check([sent(21, "930"), sent(21, "931")]);
  assert.deepEqual(shown(), [three[0], three[1], three[1], three[2]]);
  // 새 메일이 와서 930이 확인 범위 밖으로 밀렸다. 열 개까지만 보여 주고 더 있다고 알린다.
  await m.check([sent(23, "923", 11), sent(21, "931")]);
  assert.deepEqual([shown().length, more()], [10, true]);
  assert.ok(shown().every((f) => f.endsWith(" 23")));
  // 메일함의 번호가 새로 매겨져 같은 번호가 다른 메일이 됐다.
  const [moved] = m.seen();
  const other = { ...m.listed, title: "계약", uid: "923", validity: "78" };
  await m.check([other]);
  // 메일함에서 사라진 것을 알면 그 메일의 첨부만 모두 뺀다.
  m.answer({ problem: "gone" });
  await assert.rejects(m.open(moved.id), /메일함에서 찾지 못했어요/);
  const names = other.files.map((f) => f.name + " 22");
  assert.deepEqual(shown().sort(), [...names, ...three, three[1]].sort());
});
