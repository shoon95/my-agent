import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { dropUnclaimed, pruneTransient } from "../src/continuity";
import { talksLeft } from "../src/frequency";
import { settleCore } from "../src/notices";
import { planAction } from "../src/planner";
import { korea } from "./morning.test";
import { calendar } from "./overlaps.test";

const day = 1440 * 60_000;

/** 본체 달력에 장소를 적은 일정을 넣고, 어림을 맡은 작업자가 되어 답한다. */
function trips(t: TestContext) {
  const home = calendar(t);
  const { state, event, at, next } = home;
  const go = (when: string, title: string, place: string) =>
    event(when, title, { place });
  /** 강남역에서 판교역으로 20분 안에 옮겨 가야 하는 두 일정. */
  const tight = (date = "26") => [
    go(date + "T14:00-15:40", "팀 회의", "강남역"),
    go(date + "T16:00-17:00", "고객 미팅", "판교역"),
  ];
  /** 맡긴 어림이 있으면 가져가 묻는 두 곳을 준다. */
  const ask = () => {
    const job = state.db.claim("server");
    assert.ok(!job || job.kind === "travel");
    return job && { ...job, pairs: JSON.parse(job.request).pairs };
  };
  const answer = (minutes: unknown, failed = false) => {
    const job = ask();
    assert.ok(job);
    const text = JSON.stringify({ minutes });
    state.db.finish(job.id, job.lease, text, failed);
    return job.pairs;
  };
  /** 그 시각에 본체를 읽고 어림을 받은 뒤 다시 읽어, 지금까지 온 카드의 수를 준다. */
  const settle = (time: string, ...minutes: number[]) => {
    at(time);
    answer(minutes);
    return next();
  };
  return { ...home, go, tight, ask, answer, settle };
}

test("a gap too short for the trip is told once, on a card and in the private chat", (t) => {
  const { state, tight, go, at, answer, ask, next, cards, reopen } = trips(t);
  tight();
  go("27T10:00-11:00", "면담", "서울역 (1번 출구)");
  go("27T11:00", "치과", "인천공항");
  const left = talksLeft(state.db, Date.now());
  assert.equal(at("24T09:00"), 0);
  // 집 서버의 작업자만 맡고, 자료를 살피는 중이거나 기다리는 대화가 있으면 비켜 준다.
  assert.equal(state.db.claim("mac"), null);
  assert.equal(state.db.claim("server", Date.now(), false, true), null);
  state.db.enqueue("home", "chat", "안녕");
  const chat = state.db.claim("server")!;
  assert.equal(chat.kind, "chat");
  state.db.finish(chat.id, chat.lease, "네");
  state.db.write("DELETE FROM messages");
  assert.deepEqual(answer([40, 65]), [
    ["강남역", "판교역"],
    ["서울역 (1번 출구)", "인천공항"],
  ]);
  assert.equal(next(), 1);
  assert.equal(state.changed, true);
  const body = `이동 시간이 모자랄 수 있는 일정이 있어요

12월 26일 토요일
- 오후 2:00~3:40 팀 회의 · 강남역
- 오후 4:00 고객 미팅 · 판교역
- 사이 20분, 이동은 어림 40분

12월 27일 일요일
- 오전 10:00~11:00 면담 · 서울역 (1번 출구)
- 오전 11:00 치과 · 인천공항
- 사이 0분, 이동은 어림 65분

이동 시간은 AI가 장소 이름만 보고 어림했어요.`;
  const [card] = cards();
  assert.equal(card.kind, "travel");
  assert.equal(card.text, body + " 길찾기 링크는 개인 대화에 있어요.");
  const said = state.db.all("SELECT role,text FROM messages");
  // 앱은 조사 결과에 든 주소만 누르게 하고, 주소는 빈칸과 닫는 괄호에서 끊는다.
  assert.equal(said.length, 1);
  assert.equal(said[0].role, "research");
  assert.ok(said[0].text.startsWith(body + "\n\n길찾기\n- 강남역 → 판교역: "));
  const links = said[0].text.match(/https:\/\/[^\s<>)]+/g);
  assert.deepEqual(
    links.map((link: string) => [...new URL(link).searchParams.values()]),
    [
      ["1", "강남역", "판교역", "transit"],
      ["1", "서울역 (1번 출구)", "인천공항", "transit"],
    ],
  );
  assert.equal(talksLeft(state.db, Date.now()), left - 1);
  reopen();
  assert.equal(next(), 1);
  assert.equal(at("25T09:00"), 1);
  assert.equal(ask(), null);
  // 이름과 장소는 카드와 대화에만 있고, 적어 둔 어림과 표시에는 없다.
  const kept = ["settings", "travel_times", "jobs", "work_log"].map((table) =>
    state.db.all("SELECT * FROM " + table),
  );
  assert.doesNotMatch(JSON.stringify(kept), /강남|판교|서울역|회의|치과/);
});

test("only neighbours the person has to travel between are asked about", (t) => {
  const { state, go, event, at, next, ask, answer, tight } = trips(t);
  const alone = [
    ["26T14:00-15:40", "강남역", "26T16:00", " 강남 역."],
    ["26T14:00", "강남역", "26T16:00", "판교역"],
    ["26T14:00-15:00", "강남역", "26T18:01", "판교역"],
    ["26T14:00-16:01", "강남역", "26T16:00-17:00", "판교역"],
    ["26T14:00-15:40", "", "26T16:00", "판교역"],
    ["26T14:00-15:40", "-", "26T16:00", "판교역"],
    ...[
      "https://example.com/room",
      "Zoom",
      "화상 회의",
      "온라인",
      "전화",
      "meet.google.com/abc",
      "010-1234-5678",
      "강남역 010–1234–5678",
      "강남역 010 − 1234 • 5678",
      "０２) 123 4567",
      "홍길동 a@example.com",
      "현관 비밀번호: hunter2",
      "가".repeat(301),
    ].map((place) => ["26T14:00-15:40", place, "26T16:00", "판교역"]),
  ];
  for (const [first, from, second, to] of alone) {
    state.events = [];
    go(first, "팀 회의", from);
    go(second, "고객 미팅", to);
    at("24T09:00");
    assert.equal(ask(), null, `${first} ${from} ${second} ${to}`);
  }
  // 장소 칸의 자리를 고르기 같은 다른 칸으로 쓰는 표의 값은 장소가 아니다.
  for (const more of [
    { status: "cancelled" },
    { sealed: true },
    { placeIsText: false },
  ]) {
    state.events = [];
    Object.assign(tight()[0], more);
    at("24T09:00");
    assert.equal(ask(), null, JSON.stringify(more));
  }
  // 본체를 읽는 사이에 시작한 일정에서 옮겨 가는 것은 알려도 늦다.
  state.events = [];
  tight();
  state.took = 60_000;
  at("26T14:00");
  assert.equal(ask(), null);
  state.took = 0;
  // 뒤 일정이 다른 일정과 겹쳐도 앞 일정에서 옮겨 가야 하는 것은 같다.
  state.events = [];
  tight("27");
  go("27T16:30-17:30", "치과", "수원역");
  at("26T09:00");
  assert.deepEqual(answer([0]), [["강남역", "판교역"]]);
  // 사이에 장소를 모르는 일정이 있어도 그 안에 옮겨 가야 하는 것은 같다. 주소의 숫자는 전화번호가 아니다.
  state.events = [];
  go("27T10:00-11:00", "면담", "테헤란로 152 06236");
  event("27T11:10-11:40", "점심");
  event("27T11:50", "연락", { place: "전화" });
  go("27T12:00", "치과", "인천공항");
  next();
  assert.deepEqual(ask()?.pairs, [["테헤란로 152 06236", "인천공항"]]);
});

test("a trip needs ten spare minutes, and an answer that is not a time stays unknown", (t) => {
  const { state, tight, go, move, settle, at, next, answer, ask } = trips(t);
  const [, second] = tight();
  move(second, "26T16:30-17:00");
  assert.equal(settle("24T09:00", 40), 0);
  move(second, "26T16:29-17:00");
  assert.equal(next(), 1);
  const odd = [0, 601, -5, 12.5, "40", null];
  odd.forEach((_, i) => {
    go(`${25 + i}T09:00-09:40`, "면담", "강남역");
    go(`${25 + i}T09:41`, "점심", `식당 ${i}`);
  });
  at("24T10:00");
  answer(odd);
  assert.equal(next(), 1);
  // 모른다는 답도 30일 동안 적어 두고, 방향이 반대인 길도 같은 답을 쓴다.
  state.events = [];
  go("26T10:00-11:00", "면담", "판교역");
  go("26T11:00", "점심", "강남역");
  go("26T19:00-20:00", "면담", "식당 1");
  go("26T20:00", "점심", "강남역");
  assert.equal(at("25T09:00"), 2);
  assert.equal(ask(), null);
  pruneTransient(state.db, Date.now() + 28 * day);
  assert.equal(state.db.all("SELECT * FROM travel_times").length, 7);
  pruneTransient(state.db, Date.now() + 30 * day);
  assert.equal(state.db.all("SELECT * FROM travel_times").length, 0);
});

test("the model is asked five times a day at most, and not again on a day it failed", (t) => {
  const { state, go, at, ask, answer, next, settle } = trips(t);
  let count = 0;
  /** 이어지지 않는 새 두 일정을 하나 더 넣는다. */
  const more = (date = "28") => {
    const hour = String(count % 24).padStart(2, "0");
    go(`${date}T${hour}:00-${hour}:20`, "면담", `출발 ${count}`);
    go(`${date}T${hour}:30`, "점심", `도착 ${count++}`);
  };
  // 한 번에 스무 쌍까지 묻고, 나머지는 다음에 묻는다.
  for (let i = 0; i < 21; i++) more();
  at("24T09:00");
  assert.equal(answer(Array(20).fill(0)).length, 20);
  next();
  assert.deepEqual(answer([0]), [["출발 20", "도착 20"]]);
  for (let asked = 2; asked < 5; asked++) {
    more();
    next();
    // 답을 기다리는 동안에는 또 맡기지 않는다.
    assert.equal(next(), 0);
    assert.equal(state.db.all("SELECT 1 FROM jobs").length, 1);
    answer([0]);
  }
  more("29");
  next();
  assert.equal(ask(), null);
  at("25T00:01");
  for (const [minutes, failed] of [
    [[60], true],
    [[60, 60], false],
    ["6", false],
  ] as const) {
    answer(minutes, failed);
    next();
    assert.equal(ask(), null);
    at(Date.now() + day);
  }
  assert.equal(settle("28T00:03", 60), 1);
});

test("a place changed before the ask is taken is asked as it is now", (t) => {
  const { state, tight, at, next, ask } = trips(t);
  const [first, second] = tight();
  at("24T09:00");
  second.place = "수원역";
  next();
  assert.equal(state.db.all("SELECT 1 FROM jobs").length, 1);
  assert.doesNotMatch(state.db.one("SELECT request FROM jobs").request, /판교/);
  first.place = "";
  next();
  assert.equal(ask(), null);
  first.place = "강남역";
  next();
  // 가져간 뒤에는 지우지 않고 답을 기다린다.
  assert.deepEqual(ask()?.pairs, [["강남역", "수원역"]]);
  next();
  assert.equal(state.db.all("SELECT 1 FROM jobs").length, 1);
});

test("an ask that waits is dropped once the private space cannot be read", (t) => {
  const { state, tight, at, next, ask } = trips(t);
  const jobs = () => state.db.all("SELECT 1 FROM jobs").length;
  // 다른 사람이 들어온 공간은 읽지 않아, 본체가 설정만 준다.
  const shared = { quiet: null, timezone: "Asia/Seoul" };
  tight();
  at("24T09:00");
  // 본체가 답하지 않은 것은 달력이 바뀐 것이 아니다.
  settleCore(state.db, null);
  assert.equal(jobs(), 1);
  settleCore(state.db, shared);
  assert.equal(jobs(), 0);
  next();
  assert.ok(ask());
  settleCore(state.db, shared);
  assert.equal(jobs(), 1);
});

test("a trip across midnight shows the day of each event", (t) => {
  const { go, settle, cards } = trips(t);
  go("26T22:00-23:50", "회식", "강남역");
  go("27T00:10", "야간 진료", "판교역");
  assert.equal(settle("24T09:00", 40), 1);
  assert.match(
    cards()[0].text,
    /12월 26일 토요일\n- 오후 10:00~11:50 회식 · 강남역\n\n12월 27일 일요일\n- 오전 12:10 야간 진료 · 판교역\n- 사이 20분/,
  );
});

test("a trip that was moved apart is forgotten, and a weekly one is told once", (t) => {
  const { state, tight, move, settle, at, next, answer, cards } = trips(t);
  const [, second] = tight();
  assert.equal(settle("24T09:00", 40), 1);
  second.sealed = true;
  assert.equal(next(), 1);
  second.sealed = false;
  // 어림을 지워 다시 묻는 동안에도 알린 것은 잊지 않는다.
  pruneTransient(state.db, Date.now() + 30 * day);
  next();
  answer([40]);
  assert.equal(next(), 1);
  // 뒤 일정의 끝만 바꾸면 옮겨 갈 시간은 그대로다.
  move(second, "26T16:00-18:00");
  assert.equal(next(), 1);
  move(second, "26T18:00-19:00");
  assert.equal(next(), 1);
  move(second, "26T16:00-17:00");
  assert.equal(next(), 2);
  const weekly = () =>
    tight().map((row) =>
      Object.assign(row, { at: row.at + 7 * day, end: row.end! + 7 * day }),
    );
  weekly();
  assert.equal(at("27T09:00"), 2);
  // 같은 이름과 때라도 장소가 다르면 다른 길이다.
  state.events = [];
  weekly()[1].place = "수원역";
  assert.equal(settle("28T09:00", 70), 3);
  assert.match(cards()[2].text, /수원역/);
});

test("quiet hours, the daily count and the switch hold for trips too", (t) => {
  const { state, tight, at, ask, settle, next, event, cards } = trips(t);
  tight();
  planAction(state.db, { action: "preferences", enabled: false, text: "" });
  at("24T09:00");
  assert.equal(state.db.all("SELECT 1 FROM jobs").length, 0);
  planAction(state.db, { action: "preferences", enabled: true, text: "" });
  // 맡긴 사이에 끄면 묻지 않고 바로 버린다.
  next();
  planAction(state.db, { action: "preferences", enabled: false, text: "" });
  assert.equal(state.db.all("SELECT 1 FROM jobs").length, 0);
  planAction(state.db, { action: "preferences", enabled: true, text: "" });
  // 5분 동안 아무도 가져가지 않으면 버리고 새로 맡긴다.
  next();
  assert.equal(state.db.claim("server", Date.now() + 5 * 60_001), null);
  dropUnclaimed(state.db, Date.now() + 5 * 60_001);
  assert.equal(state.db.all("SELECT 1 FROM jobs").length, 0);
  state.quiet = { start: 22 * 60, end: 7 * 60 };
  at("24T22:30");
  assert.equal(ask(), null);
  assert.equal(at("25T06:59"), 0);
  assert.equal(settle("25T07:00", 40), 1);
  planAction(state.db, { action: "frequency", value: "less" });
  tight("27");
  assert.equal(next(), 1);
  assert.equal(at("26T09:00"), 2);
  // 겹치는 일정의 카드는 따로 센다.
  event("28T10:00-11:00", "치과");
  event("28T10:30-11:30", "알파 회의");
  assert.equal(next(), 3);
  assert.equal(cards()[2].kind, "overlap");
  const roles = state.db.all("SELECT role FROM messages").map((m) => m.role);
  assert.deepEqual(roles, ["research", "research", "assistant"]);
});

test("events past the first sixty are neither told nor forgotten", (t) => {
  const { state, tight, settle, next, event, go } = trips(t);
  tight("30");
  assert.equal(settle("24T09:00", 40), 1);
  const told = () =>
    Object.keys(
      JSON.parse(state.db.one("SELECT v FROM settings WHERE k='travels'").v),
    );
  const [mark] = told();
  for (let i = 0; i < 60; i++)
    go(
      `25T${String(i % 24).padStart(2, "0")}:${i < 24 ? 10 : i < 48 ? 30 : 50}`,
      "연락",
      "강남역",
    );
  assert.equal(next(), 1);
  assert.deepEqual(told(), [mark]);
  state.events = state.events.slice(0, 2);
  assert.equal(next(), 1);
});
