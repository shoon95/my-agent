import "./plan-by-talk.test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { remember } from "../src/continuity";
import { moveFrequency } from "../src/frequency";
import { settleQuiet } from "../src/notices";
import { dashboard, mailNotice, planAction } from "../src/planner";
import { runPlanner } from "../src/planner";
import { storeSetting, wake } from "../src/settings";
import { Store } from "../src/store";

const minute = 60_000;
const korea = (time: string) => Date.parse(`2026-12-${time}:00+09:00`);

/** 가상 시계로 도는 하루. 모델 자리에는 정해 둔 답이 있고, 받은 자료를 모두 적어 둔다. */
function days(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: korea("22T08:00") });
  const dir = mkdtempSync("/tmp/frequency-");
  const open = () => new Store(dir + "/personal.sqlite");
  const asked: { at: number; updates: string[]; review: string[] }[] = [];
  const state = { db: open(), answer: (_: any): object => ({}) };
  t.after(() => {
    state.db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const news = (label: string, kind = "sms") => {
    remember(state.db, label, kind, label, label + " 내용");
    wake(state.db);
  };
  const claim = () => {
    runPlanner(state.db, false);
    const job = state.db.claim("server");
    if (!job) return null;
    const input = JSON.parse(job.request);
    const updates = input.updates.map((u: { label: string }) => u.label);
    asked.push({ at: Date.now(), updates, review: input.review });
    const said = { note: "제안 " + asked.length, later: "", minutes: 0 };
    const text = JSON.stringify({ ...said, ...state.answer(input) });
    return () => state.db.finish(job.id, job.lease, text);
  };
  /** 그때까지 5분마다 확인하고, every분마다 새 소식을 하나 넣는다. */
  const until = (time: string, every = 0) => {
    for (let now = Date.now(); now < korea(time);) {
      t.mock.timers.setTime((now += 5 * minute));
      if (every && now % (every * minute) === 0) news("소식 " + now);
      claim()?.();
    }
  };
  const said = () =>
    state.db
      .all("SELECT text FROM messages WHERE role='assistant' ORDER BY id")
      .map((m): string => m.text);
  const reopen = () => {
    state.db.db.close();
    state.db = open();
  };
  const choose = (value: string) =>
    planAction(state.db, { action: "frequency", value });
  const remind = (text: string, at: string) =>
    planAction(state.db, { action: "later", text, at: korea(at) });
  /** from에 시작한 확인의 답이 to에 온다. */
  const answer = (from: string, to: string) => {
    t.mock.timers.setTime(korea(from));
    const finish = claim()!;
    t.mock.timers.setTime(korea(to));
    finish();
  };
  const talk = { news, claim, until, said, answer };
  return { state, asked, reopen, choose, remind, ...talk };
}

for (const [value, most] of [
  ["less", 1],
  ["normal", 3],
  ["more", 6],
] as const)
  test(`${value} speaks first ${most} times a day, asks the model no more, and keeps later news for the next day`, (t) => {
    const day = days(t);
    assert.equal(dashboard(day.state.db).frequency.value, "normal");
    day.choose(value);
    assert.equal(dashboard(day.state.db).frequency.perDay, most);
    assert.throws(() => day.choose("off"), /다시 선택/);
    day.until("22T23:55", 20);
    assert.equal(day.said().length, most);
    assert.equal(day.asked.length, most);
    const read = day.asked.flatMap((a) => a.updates);
    const held = day.state.db
      .all("SELECT label FROM inputs")
      .map((i) => i.label)
      .filter((label) => !read.includes(label));
    assert.ok(held.length > 18);
    day.news("새날 소식");
    day.until("23T08:00");
    const first = day.asked[most].updates;
    assert.ok([...held, "새날 소식"].every((label) => first.includes(label)));
    // 다 읽은 뒤에는 다시 가까운 것만 준다.
    day.news("그다음 소식");
    day.until("23T20:00");
    if (most > 1) assert.equal(day.asked[most + 1].updates.length, 18);
  });

test("a model with nothing to say is asked at most once per interval", (t) => {
  const day = days(t);
  day.state.answer = () => ({ note: "" });
  day.until("22T20:00", 5);
  const gaps = day.asked.slice(1).map((a, i) => a.at - day.asked[i].at);
  assert.equal(day.asked.length, 6);
  assert.ok(gaps.every((gap) => gap >= 120 * minute));
  assert.deepEqual(day.said(), []);
});

test("the day's count survives a restart, a lower step and an answer that comes after it", (t) => {
  const day = days(t);
  day.choose("more");
  day.until("22T09:00", 20);
  const before = day.said().length;
  day.news("늦은 소식");
  t.mock.timers.setTime(korea("22T09:40"));
  const finish = day.claim()!;
  day.choose("less");
  finish();
  day.reopen();
  day.until("22T23:55", 20);
  assert.equal(day.said().length, before);
  day.news("새날 소식");
  day.until("23T06:00");
  assert.equal(day.said().length, before + 1);
  assert.ok(day.asked.at(-1)!.updates.includes("늦은 소식"));
  // 늘리면 미뤄 둔 소식을 그날 바로 다시 본다.
  day.news("한 번 더");
  day.until("23T10:00");
  assert.equal(day.said().length, before + 1);
  day.choose("normal");
  day.until("23T10:05");
  assert.equal(day.said().length, before + 2);
});

test("what the user scheduled and important mail are told past the cap, and other mail is not", (t) => {
  const day = days(t);
  day.choose("less");
  // 정한 때의 알림과 그 내용은 그날 먼저 걸 말을 줄이지 않는다.
  day.remind("책 읽기", "22T08:15");
  day.until("22T13:00", 20);
  assert.equal(day.said().length, 3);
  day.remind("발표 연습", "22T14:00");
  day.until("22T14:00");
  assert.deepEqual(day.asked.at(-1)!.review, ["발표 연습"]);
  assert.equal(day.said().length, 5);
  day.state.answer = ({ updates }) => ({
    importantMail: updates.findIndex((u: any) => u.label === "회신") + 1,
  });
  day.news("상한 뒤 소식");
  day.until("22T15:00");
  day.news("광고", "mail");
  day.until("22T16:00", 20);
  assert.deepEqual(day.asked.at(-1)!.updates, ["광고"]);
  assert.equal(day.said().length, 5);
  day.news("회신", "mail");
  // 메일을 읽는 사이 시작된 확인도 그 메일을 읽은 것으로 친다.
  runPlanner(day.state.db, true, Date.now() - 5000);
  day.until("22T23:00", 20);
  assert.equal(day.asked.filter((a) => a.updates[0] === "회신").length, 1);
  assert.deepEqual(day.asked.at(-1)!.updates, ["회신"]);
  assert.equal(day.said().length, 6);
  assert.ok(mailNotice(day.state.db));
  day.until("23T01:00", 20);
  assert.ok(day.asked.at(-1)!.updates.includes("상한 뒤 소식"));
});

test("a topic the assistant set counts too, and waits for the next day past the cap", (t) => {
  const day = days(t);
  day.state.answer = ({ review }) =>
    review.length ? {} : { later: "발표 자료", minutes: 60 };
  day.news("처음 소식");
  day.until("22T10:00");
  // 첫 말, 다시 알림, 그 내용으로 세 번이다.
  assert.equal(day.said().length, 3);
  assert.match(day.said()[1], /발표 자료/);
  day.until("22T23:00", 20);
  assert.equal(day.said().length, 3);

  day.choose("less");
  t.mock.timers.setTime(korea("23T08:00"));
  day.news("이튿날 소식");
  day.until("23T23:00", 20);
  assert.equal(day.said().length, 4);
  assert.deepEqual(dashboard(day.state.db).followups, []);
  day.news("광고", "mail");
  day.until("24T01:00", 20);
  assert.equal(day.said().length, 5);
  assert.deepEqual(day.asked.at(-1)!.review, ["발표 자료"]);

  // 한 번 남았으면 알림을 따로 보내지 않고 그 내용을 말한다.
  day.choose("normal");
  day.until("24T04:00", 20);
  assert.equal(day.said().length, 7);
  assert.match(day.said()[6], /^제안/);
});

const later = { later: "발표 자료", minutes: 60 };
const quietFrom = (start: number, end: number) => ({
  quiet: { start, end, timezone: "Asia/Seoul" },
});

for (const [what, value, quiet, next] of [
  ["past the cap", "less", { quiet: null }, "23T00:00"],
  ["in quiet hours", "more", quietFrom(540, 1320), "22T22:00"],
] as const)
  test(`${what}, a topic the user set is told alone and the assistant's waits`, (t) => {
    const day = days(t);
    settleQuiet(day.state.db, quiet);
    day.choose(value);
    day.state.answer = () => (day.asked.length === 1 ? later : {});
    day.remind("운동", "22T10:00");
    day.news("처음 소식");
    day.until("22T10:00");
    assert.deepEqual(day.asked[1].review, ["운동"]);
    assert.equal(day.said().length, 3);
    day.until("23T00:05", 5);
    assert.deepEqual(day.asked[2].review, ["발표 자료"]);
    assert.equal(day.asked[2].at, korea(next));
  });

test("topics of both kinds go one after the other, and only the assistant's is counted", (t) => {
  const day = days(t);
  day.state.answer = () => (day.asked.length === 1 ? later : {});
  day.news("처음 소식");
  day.until("22T08:05");
  // 제목만 적어 두던 모양의 주제도 읽는다.
  storeSetting(day.state.db, "due", JSON.stringify(["옛 주제"]));
  day.remind("운동", "22T09:05");
  day.until("22T09:05");
  assert.deepEqual(day.asked[1].review, ["운동"]);
  assert.equal(day.said().length, 4);
  // 센 것은 첫 말과 비서가 정한 알림뿐이라 한 번 남고, 그 한 번은 비서의 주제에 쓴다.
  day.until("22T09:10");
  assert.deepEqual(day.asked[2].review.toSorted(), ["발표 자료", "옛 주제"]);
  day.until("22T22:00", 20);
  assert.equal(day.said().length, 5);
});

test("a day turns at midnight where the user is, and quiet hours hold talk until they end", (t) => {
  const day = days(t);
  const place = (timezone: string, quiet: object | null = null) =>
    settleQuiet(day.state.db, { quiet: quiet as null, timezone });
  day.choose("less");
  // 로스앤젤레스의 자정은 서울의 17시다.
  place("America/Los_Angeles");
  day.until("22T16:55", 20);
  assert.equal(day.said().length, 1);
  day.until("22T18:00", 20);
  assert.equal(day.said().length, 2);

  // 서울에서는 두 번 모두 오늘 한 말이다.
  place("Asia/Seoul");
  day.until("22T23:00", 20);
  assert.equal(day.said().length, 2);

  // 새 하루의 말이 남아 있어도 새 메일만 살핀다. 본체가 답하지 않으면 마지막 값을 쓴다.
  place("Asia/Seoul", { start: 1380, end: 420, timezone: "Asia/Seoul" });
  settleQuiet(day.state.db, null);
  day.until("23T01:00", 20);
  assert.equal(day.asked.length, 2);
  day.news("광고", "mail");
  runPlanner(day.state.db, true);
  day.until("23T06:55", 20);
  assert.deepEqual(day.asked[2].updates, ["광고"]);
  assert.equal(day.asked.length, 3);
  assert.equal(day.said().length, 2);
  day.until("23T07:05");
  assert.equal(day.said().length, 3);
  assert.ok(day.asked[3].updates.length > 18);
});

for (const held of [[], ["발표 자료"]])
  test(`quiet hours that start before the answer hold it, its news and its ${held.length} topics until they end`, (t) => {
    const day = days(t);
    settleQuiet(day.state.db, quietFrom(540, 600));
    day.choose("less");
    storeSetting(day.state.db, "due", JSON.stringify(held));
    for (let i = 0; i < 20; i++) day.news("소식 " + i);
    day.answer("22T08:59", "22T09:01");
    assert.deepEqual(day.said(), []);
    day.until("22T10:10");
    assert.equal(day.asked[1].at, korea("22T10:01"));
    assert.ok(day.asked[1].updates.includes("소식 0"));
    assert.deepEqual(day.asked[1].review, held);
    assert.equal(day.said().length, 1);

    // 직접 정한 것과 중요한 메일은 그래도 말한다.
    day.remind("운동", "23T08:59");
    day.answer("23T08:59", "23T09:01");
    assert.equal(day.said().length, 3);
    day.state.answer = () => ({ importantMail: 1 });
    t.mock.timers.setTime(korea("24T08:58"));
    day.news("회신", "mail");
    day.answer("24T08:59", "24T09:01");
    assert.equal(day.said().length, 4);
  });

test("a late answer does not put off a topic the user set meanwhile", (t) => {
  const day = days(t);
  settleQuiet(day.state.db, quietFrom(540, 600));
  day.news("처음 소식");
  day.remind("운동", "22T09:00");
  t.mock.timers.setTime(korea("22T08:59"));
  const finish = day.claim()!;
  t.mock.timers.setTime(korea("22T09:00"));
  assert.equal(day.claim(), null);
  finish();
  day.until("22T09:05");
  assert.deepEqual(day.asked[1]?.review, ["운동"]);

  // 미뤄 둔 소식은 그 뒤 간격을 채우지 않고 방해 금지가 끝나는 때 본다.
  day.until("22T10:00");
  assert.equal(day.asked[2]?.at, korea("22T10:00"));
  assert.ok(day.asked[2].updates.includes("처음 소식"));
});

test("a check of mail alone does not make other news read", (t) => {
  const { state, news, answer, until, asked, said } = days(t);
  settleQuiet(state.db, quietFrom(480, 600));
  for (let i = 0; i < 19; i++) news("소식 " + i);
  news("광고", "mail");
  runPlanner(state.db, true);
  // 답이 방해 금지가 끝난 뒤에 와도 중요하지 않은 메일은 말하지 않는다.
  answer("22T09:59", "22T10:00");
  assert.deepEqual(asked[0].updates, ["광고"]);
  assert.deepEqual(said(), []);
  until("22T10:30");
  assert.equal(asked[1].updates.length, 20);
});

test("news seen before the read point was kept is not given again", (t) => {
  const day = days(t);
  for (let i = 0; i < 30; i++) day.news("본 소식 " + i);
  storeSetting(day.state.db, "lastWake", String(Date.now()));
  t.mock.timers.setTime(korea("22T12:00"));
  day.news("광고", "mail");
  day.until("22T12:05");
  assert.equal(day.asked[0].updates.length, 18);
});

test("one request in chat moves one step, once per run, and stops at either end", (t) => {
  const { db } = days(t).state;
  const move = (change: string, run: string) => {
    const { before, after, perDay } = moveFrequency(db, change, run);
    return `${before} ${after} ${perDay}`;
  };
  assert.equal(move("less", "a"), "보통 적게 1");
  assert.equal(move("less", "a"), "보통 적게 1");
  // 다른 실행이 끼어도 다시 부른 실행은 처음 결과만 받는다.
  assert.equal(move("more", "between"), "적게 보통 3");
  assert.equal(move("less", "a"), "보통 적게 1");
  // 마지막 하나만 두던 모양의 값도 읽는다.
  const old = { before: "자주", after: "보통", perDay: 3 };
  const kept = { run: "old", result: old };
  storeSetting(db, "frequencyMove", JSON.stringify(kept));
  assert.equal(move("less", "old"), "자주 보통 3");
  assert.equal(move("less", "b"), "보통 적게 1");
  assert.equal(move("more", "c"), "적게 보통 3");
  assert.equal(move("more", "d"), "보통 자주 6");
  assert.equal(move("more", "e"), "자주 자주 6");
  assert.equal(move("off", "f"), "자주 자주 6");
});
