import assert from "node:assert/strict";
import * as fs from "node:fs";
import test, { type TestContext } from "node:test";
import {
  nudgeInstruction,
  replyInstruction,
  requestInstruction,
  travelInstruction,
} from "../src/brief.prompt";
import { chiefContext, pruneTransient, withCore } from "../src/continuity";
import { dashboard, planAction, reviewWithMail } from "../src/planner";
import { setting, storeSetting } from "../src/settings";
import { Mailbox } from "../src/sources";
import type { Unanswered } from "../src/unanswered";
import { korea, mornings } from "./morning.test";

const secret = "본문에만 있는 이야기";
const letter = (
  id: string,
  title: string,
  to = "kim@example.com",
): Unanswered => ({ id, to, title, excerpt: secret, at: korea("18T00:30") });

/** 답이 없는 메일을 23일 아침 브리핑에 적는다. 모델은 감사 인사만 빼고 고른다. */
async function told(t: TestContext, ...mails: Unanswered[]) {
  const morning = mornings(t);
  const { state, at } = morning;
  const { db } = state;
  state.answer = ({ waiting = [], said = [] }) => ({
    waitingMails: waiting.flatMap(({ title }: Unanswered, n: number) =>
      title === "감사합니다" ? [] : [n + 1],
    ),
    promises: said.map((_: unknown, n: number) => n + 1),
  });
  state.sent = mails;
  await at("23T08:00");
  storeSetting(db, "wake", "");
  const list = () => dashboard(db).nudges;
  const move = (id: string, to: string) =>
    planAction(db, { action: "nudge", id, to });
  const answer = (reply: string) => {
    const job = db.claim("server")!;
    db.finish(job.id, job.lease, JSON.stringify({ reply }));
  };
  const count = (table: string) => db.one(`SELECT count(*) n FROM ${table}`).n;
  return { ...morning, db, list, move, answer, count };
}

test("a mail named in the briefing can be asked about again, from its title and day only", async (t) => {
  const { db, state, at, list, move, answer, count } = await told(
    t,
    letter("z", "감사합니다"),
    letter("a", "견적\n문의"),
    letter("b", "RE: 일정 조율", "lee@example.com 외 1명"),
    letter("c", ""),
    letter("d", "개수로만 알린 메일"),
  );
  const none = { state: "none", text: "", at: 0 };
  const sent = "12월 18일에 보냄";
  assert.deepEqual(list(), {
    summary: "3개",
    left: [
      {
        id: "a",
        text: "견적 문의",
        detail: `kim@example.com · ${sent}`,
        reply: { ...none, to: "kim@example.com", subject: "Re: 견적 문의" },
      },
      {
        id: "b",
        text: "RE: 일정 조율",
        detail: `lee@example.com 외 1명 · ${sent}`,
        reply: { ...none, to: "", subject: "RE: 일정 조율" },
      },
      {
        id: "c",
        text: "제목 없음",
        detail: `kim@example.com · ${sent}`,
        reply: { ...none, to: "kim@example.com", subject: "" },
      },
    ],
    removed: [],
  });
  assert.deepEqual(
    { ...db.one("SELECT * FROM nudges WHERE id='a'") },
    {
      ...{ id: "a", who: "kim@example.com", title: "견적\n문의" },
      ...{ at: korea("18T00:30"), told: korea("23T08:00") },
      ...{ thread: "a", removed: null, job: null, reply: null, drafted: null },
    },
  );
  const { tables } = db.one(
    "SELECT json_group_array(name) tables FROM sqlite_master WHERE type='table'",
  );
  const kept = JSON.parse(tables).map((x: string) =>
    db.all(`SELECT * FROM "${x}"`),
  );
  assert.doesNotMatch(JSON.stringify(kept), /본문에만|개수로만|감사합니다/);

  const others = ["messages", "suggestions", "library", "work_log", "tasks"];
  const before = others.map(count);
  move("a", "reply");
  move("a", "reply");
  assert.equal(list().left[0].reply.state, "writing");
  assert.deepEqual([count("jobs"), db.claim("mac")], [1, null]);
  const job = db.claim("server")!;
  const { id, lease, ...rest } = job;
  assert.deepEqual(rest, {
    room: "home",
    kind: "reply",
    request: JSON.stringify({ subject: "견적\n문의", sent: "2026-12-18" }),
    attempt: 0,
    context: {},
  });
  assert.equal(requestInstruction(job), nudgeInstruction);
  const read = () => assert.fail("본체의 글을 읽지 않는다");
  assert.equal(await withCore(db, job, read), job);
  db.finish(id, lease, JSON.stringify({ reply: "다시 여쭙니다.\n" }));
  assert.deepEqual(list().left[0].reply, {
    ...{ state: "ready", text: "다시 여쭙니다.", at: Date.now() },
    ...{ to: "kim@example.com", subject: "Re: 견적 문의" },
  });
  assert.deepEqual([others.map(count), count("jobs")], [before, 0]);
  for (const other of [chiefContext(db), db.chatContext("home")])
    assert.doesNotMatch(JSON.stringify(other), /다시 여쭙니다/);
  move("a", "reply");
  answer("길".repeat(1201));
  assert.deepEqual(
    [list().left[0].reply.state, list().left[0].reply.text],
    ["failed", ""],
  );
  // 개수로만 알린 메일은 이름을 적은 날부터 목록에 있다.
  await at("24T08:00");
  assert.deepEqual(state.input.waiting.length, 1);
  assert.equal(list().summary, "4개");
});

test("each kind of draft gets its own instruction, and both share twenty a day", async (t) => {
  const { db, state, at, list, move, answer } = await told(
    t,
    letter("a", "견적 문의"),
  );
  const written = { mail: "p", thread: "p", to: "lee@example.com" };
  const text = "24일까지 견적서 보내 드릴게요.";
  state.written = [{ ...written, title: "견적", text, at: korea("23T09:00") }];
  await at("24T08:00");
  storeSetting(db, "wake", "");
  const promise = () => dashboard(db).promises.left[0];
  const reply = () =>
    planAction(db, { action: "promise", id: promise().id, to: "reply" });
  reply();
  const job = db.claim("server")!;
  assert.equal(requestInstruction(job), replyInstruction);
  db.finish(job.id, job.lease, JSON.stringify({ reply: "약속의 글" }));
  assert.equal(
    requestInstruction({ kind: "travel", request: "" }),
    travelInstruction,
  );
  assert.equal(requestInstruction({ kind: "chat", request: "" }), undefined);
  // 두 초안은 서로의 자리에 적히지 않는다.
  assert.equal(list().left[0].reply.state, "none");
  for (let n = 1; n < 20; n++) {
    move("a", "reply");
    answer("다시 묻는 글");
  }
  assert.equal(promise().reply?.text, "약속의 글");
  assert.equal(setting(db, "repliesAsked"), "2026-12-24 20");
  assert.throws(() => move("a", "reply"), /하루에 20번까지/);
  assert.throws(reply, /하루에 20번까지/);
  assert.equal(list().left[0].reply.text, "다시 묻는 글");
});

test("one is taken off, put back with its draft, and gone two weeks after it was told", async (t) => {
  const { db, list, move, answer, count } = await told(
    t,
    letter("a", "견적 문의"),
    letter("b", "일정 조율"),
  );
  move("a", "reply");
  answer("다시 여쭙니다.");
  move("a", "remove");
  assert.deepEqual(
    [list().summary, list().left.length, list().removed[0].id],
    ["1개", 1, "a"],
  );
  for (const [id, to] of [
    ["a", "reply"],
    ["x", "remove"],
    ["b", "task"],
  ])
    assert.throws(() => move(id, to), /찾지 못했어요/);
  move("b", "remove");
  assert.equal(list().summary, "기다리는 메일이 없어요");
  move("a", "restore");
  assert.equal(list().left[0].reply.text, "다시 여쭙니다.");
  move("b", "restore");
  // 뺀 것은 마지막 다섯 개만 되살릴 수 있다.
  for (let n = 1; n < 7; n++)
    db.write(
      "INSERT INTO nudges(id,thread,who,title,at,told,removed) VALUES(?,'','','',0,?,?)",
      ...["r" + n, Date.now(), n],
    );
  assert.equal(
    list()
      .removed.map((row) => row.id)
      .join(),
    "r6,r5,r4,r3,r2",
  );

  const later = (days: number) => korea("23T08:00") + days * 86_400_000;
  pruneTransient(db, later(14));
  assert.equal(count("nudges"), 8);
  // 넘기기 전에 지워지면 모델에 보내지 않고, 쓰는 사이에 지워지면 받은 글을 버린다.
  move("a", "reply");
  move("b", "reply");
  const job = db.claim("server")!;
  pruneTransient(db, later(14) + 1);
  assert.equal(count("nudges"), 0);
  assert.equal(db.claim("server"), null);
  db.finish(job.id, job.lease, JSON.stringify({ reply: "늦은 글" }));
  assert.deepEqual([count("nudges"), count("jobs")], [0, 0]);
});

test("an answer seen in the morning erases it, and so does disconnecting the mail", async (t) => {
  const { db, state, list, count } = await told(
    t,
    { ...letter("a", "견적 문의"), thread: "first" },
    letter("b", "일정 조율"),
  );
  // 메일과 대화를 가리키는 값은 서버에만 있고 모델에는 가지 않는다.
  const [shown] = state.input.waiting;
  assert.deepEqual(Object.keys(shown).sort(), ["at", "excerpt", "title", "to"]);
  const dir = fs.mkdtempSync("/tmp/nudges-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let answered = ["a", "다른 메일"];
  const asked: unknown[] = [];
  const mailbox = new Mailbox(db, dir, "member", "fake", async (...given) => {
    const received = { sender: "lee@example.com", title: "소식", excerpt: "" };
    if (given[3]) asked.push(given[3].told);
    return [...(given[3] ? [{ answered }] : []), received] as any;
  });
  const mail = { mail: "example@naver.com", password: "notARealSecret" };
  await mailbox.check({ action: "attachMail", ...mail });
  assert.equal(count("nudges"), 2);
  t.mock.timers.setTime(korea("24T08:00"));
  await reviewWithMail(db, mailbox, Date.now(), async () => ({ entries: [] }));
  // 오래전에 보낸 메일의 답도 알아보게, 목록에 남은 메일과 그 대화를 함께 묻는다.
  const at = korea("18T00:30");
  assert.deepEqual(
    asked.map((rows) => JSON.parse(JSON.stringify(rows))),
    [
      [
        { id: "a", thread: "first", at },
        { id: "b", thread: "b", at },
      ],
    ],
  );
  assert.deepEqual(
    list().left.map((row) => row.id),
    ["b"],
  );
  assert.deepEqual(
    db.all("SELECT label FROM inputs").map((row) => row.label),
    ["lee@example.com"],
  );
  mailbox.disconnect();
  assert.equal(count("nudges"), 0);
  assert.ok(setting(db, "sentDone/b"));
});
