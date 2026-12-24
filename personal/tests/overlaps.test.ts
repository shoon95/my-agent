import assert from "node:assert/strict";
import * as fs from "node:fs";
import test, { type TestContext } from "node:test";
import { countTalk, talksLeft } from "../src/frequency";
import { settleCore } from "../src/notices";
import { dashboard, planAction } from "../src/planner";
import { setting } from "../src/settings";
import { Store } from "../src/store";
import { korea } from "./morning.test";

const minute = 60_000,
  week = 7 * 1440 * minute;

type Event = {
  id: string;
  title: string;
  at: number;
  end: number | null;
  status?: string;
  place?: string;
  placeIsText?: boolean;
  /** 본체가 글을 풀지 못했다. */
  sealed?: boolean;
};

/** 가상 시계로 도는 하루. 본체 달력 자리에는 정해 둔 일정이 있다. */
export function calendar(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: korea("24T09:00") });
  const dir = fs.mkdtempSync("/tmp/overlaps-");
  const open = () => new Store(dir + "/personal.sqlite");
  const state = {
    db: open(),
    events: [] as Event[],
    quiet: null as { start: number; end: number } | null,
    timezone: "Asia/Seoul",
    /** 본체를 읽는 데 걸린 시간. */
    took: 0,
    /** 마지막으로 읽었을 때 화면에 다시 읽으라고 알리는지. */
    changed: false,
  };
  t.after(() => {
    state.db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  /** when은 "26T10:00-11:00"이고, 끝을 정하지 않은 일정은 "26T10:00"이다. */
  const times = (when: string) => {
    const [at, end] = when.split("-");
    const day = when.slice(0, 3);
    return {
      at: korea(at),
      end: end ? korea(end.includes("T") ? end : day + end) : null,
    };
  };
  const event = (when: string, title: string, more: Partial<Event> = {}) => {
    const id = title + state.events.length;
    const row: Event = { id, title, ...times(when), ...more };
    state.events.push(row);
    return row;
  };
  /** 두 일정을 겹치게 넣는다. */
  const pair = (when: string, title = "치과") => [
    event(`${when}:00-${when.slice(3)}:40`, title),
    event(`${when}:20-${when.slice(3)}:50`, "알파 회의"),
  ];
  const move = (row: Event, when: string) => Object.assign(row, times(when));
  const cards = () =>
    state.db.all(
      "SELECT text,at,kind FROM briefings WHERE kind!='connection' ORDER BY at,rowid",
    );
  /** 그 시각에 본체를 읽고, 지금까지 온 카드의 수를 준다. */
  const at = (time: string | number) => {
    t.mock.timers.setTime(typeof time === "string" ? korea(time) : time);
    const read = state.events
      .filter((e) => {
        const wait = e.at - Date.now() + state.took;
        return wait > 0 && wait <= week;
      })
      .sort((a, b) => a.at - b.at)
      .slice(0, 61);
    // 본체는 겹치지 않고 가까이 있기만 한 일정을 따로 준다. 시험에서는 장소를 적은 것이 그렇다.
    const meets = (a: Event) =>
      read.some((b) => b !== a && a.at < (b.end ?? 0) && b.at < (a.end ?? 0));
    const [nearby, upcoming] = [true, false].map((near) =>
      read
        .filter((e) => near === (e.place !== undefined && !meets(e)))
        .map(({ title, status = "planned", sealed, place, ...row }) => ({
          ...{ titleFields: ["title"], placeIsText: true, ...row },
          values: sealed
            ? null
            : JSON.stringify({ title, status, location: place }),
        })),
    );
    const { timezone } = state;
    const quiet = state.quiet && { ...state.quiet, timezone };
    state.changed = settleCore(state.db, {
      upcoming,
      nearby,
      quiet,
      timezone,
    });
    return cards().length;
  };
  const next = () => at(Date.now() + minute);
  const reopen = () => {
    state.db.db.close();
    state.db = open();
  };
  return { state, event, pair, move, cards, at, next, reopen };
}

test("two events that overlap are told once, on a card and in the private chat", (t) => {
  const { state, event, cards, at, next, reopen } = calendar(t);
  assert.equal(at("24T09:00"), 0);
  event("26T08:30-09:30", "치과");
  event("26T08:00-13:00", "알파\n견적 회의");
  event("26T14:00-15:00", "점심");
  const left = talksLeft(state.db, Date.now());
  assert.equal(at("24T09:01"), 1);
  assert.equal(state.changed, true);
  assert.equal(
    cards()[0].text,
    `시간이 겹치는 일정이 있어요

12월 26일 토요일
- 오전 8:00 ~ 오후 1:00 알파 견적 회의
- 오전 8:30~9:30 치과`,
  );
  assert.equal(talksLeft(state.db, Date.now()), left - 1);
  const said = () => state.db.all("SELECT * FROM messages WHERE room='home'");
  assert.equal(said()[0].text, cards()[0].text);
  assert.equal(next(), 1);
  assert.equal(state.changed, false);
  reopen();
  planAction(state.db, {
    action: "hide",
    id: dashboard(state.db).feed[0].id,
  });
  assert.equal(next(), 1);
  assert.equal(said().length, 1);
  assert.deepEqual(state.db.all("SELECT * FROM jobs"), []);
  assert.doesNotMatch(setting(state.db, "overlaps"), /치과|알파/);
});

test("only two different events that are both on at one moment overlap", (t) => {
  const { state, event, cards, at } = calendar(t);
  let now = korea("24T09:00");
  const tells = (first: string, second: string, more = {}, title = "나") => {
    state.events = [];
    event(first, "가");
    event(second, title, more);
    at((now += minute));
    const [card] = cards();
    // 겹치지 않게 비워 두고, 하루 횟수에 걸리지 않게 센 것을 지운다.
    state.events = [];
    state.db.write("DELETE FROM briefings");
    at((now += minute));
    return card?.text as string | undefined;
  };
  const whole = "26T10:00-11:00";
  for (const second of [
    "26T10:30-10:40",
    "26T09:00-12:00",
    "26T10:00-11:00",
    "26T10:30",
    "26T10:00",
    "26T10:30-10:30",
    "25T22:00-26T10:01",
  ]) {
    assert.ok(tells(whole, second), second);
    assert.ok(tells(second, whole), second);
  }
  for (const second of [
    "26T11:00-12:00",
    "26T09:00-10:00",
    "26T09:30",
    "26T11:00",
    "27T10:00-11:00",
  ]) {
    assert.ok(!tells(whole, second), second);
    assert.ok(!tells(second, whole), second);
  }
  assert.ok(!tells("26T10:00", "26T10:00"));
  assert.ok(!tells(whole, whole, {}, "가"));
  assert.ok(tells(whole, "26T10:00-11:30", {}, "가"));
  assert.ok(tells(whole, "26T10:30-11:00", {}, "가"));
  const overnight = tells("27T23:00-28T02:00", "28T00:30-01:00");
  assert.match(overnight!, /12월 28일 월요일\n.* 가\n- 오전 12:30~1:00 나$/);
  const evening = tells("27T22:00-28T02:00", "27T23:00-23:30");
  assert.match(evening!, /12월 27일 일요일\n.* 가\n- 오후 11:00~11:30 나$/);
  for (const more of [
    { status: "cancelled" },
    { status: "done" },
    { sealed: true },
    { title: " " },
  ])
    assert.ok(!tells(whole, whole, more), JSON.stringify(more));
});

test("a pair moved apart is told again when it overlaps again, but not for a new name", (t) => {
  const { state, pair, move, cards, at, next } = calendar(t);
  planAction(state.db, { action: "frequency", value: "more" });
  const [dentist] = pair("26T10");
  assert.equal(next(), 1);
  dentist.title = "서울치과";
  assert.equal(next(), 1);
  move(dentist, "26T14:00-14:40");
  assert.equal(next(), 1);
  move(dentist, "26T10:00-10:40");
  assert.equal(next(), 2);
  move(dentist, "26T10:30-11:10");
  assert.equal(next(), 3);
  assert.match(cards()[2].text, /10:20~10:50 알파 회의\n- 오전 10:30~11:10/);
  move(dentist, "26T10:30-11:30");
  assert.equal(next(), 4);
  dentist.status = "cancelled";
  assert.equal(at("26T09:00"), 4);
});

test("the same overlap every week is told only the first time", (t) => {
  const { state, event, at, cards } = calendar(t);
  // 본체에는 되풀이하는 일정이 없어 주마다 다른 일정으로 들어 있다.
  const weekly = (n: number, title = "치과", end = "12:00") => {
    const meeting = event("26T11:30-12:30", "알파 회의");
    const rows = [event("26T10:00-" + end, title), meeting];
    for (const row of rows)
      Object.assign(row, { at: row.at + n * week, end: row.end! + n * week });
    return rows[0].at;
  };
  let now = korea("24T09:00");
  const until = (time: number) => {
    while (now < time) at((now += 60 * minute));
    return cards().length;
  };
  // 요일이 다르면 이름과 때가 같아도 다른 쌍이다.
  weekly(0);
  weekly(1 / 7);
  assert.equal(until(korea("24T10:00")), 1);
  assert.match(cards()[0].text, /26일 토요일[^]*27일 일요일/);
  weekly(1);
  assert.equal(until(weekly(2)), 1);
  // 한 주를 건너뛰어도 같은 것으로 본다. 이름이나 끝이 다르면 새로 알린다.
  assert.equal(until(weekly(4)), 1);
  assert.equal(until(weekly(5, "면접")), 2);
  const last = weekly(6, "치과", "12:10");
  assert.equal(until(last), 3);
  // 지난 것은 두 주 뒤에 치운다.
  until(last + 3 * week);
  assert.equal(setting(state.db, "overlaps"), "{}");
});

test("many overlaps come as one card with three pairs and a count", (t) => {
  const { state, event, cards, next } = calendar(t);
  event("26T09:00-20:00", "행사");
  for (const hour of ["09", "12", "14", "16", "18"])
    event(`26T${hour}:00-${hour}:40`, "치과");
  // 같은 일정이 두 번 들어와도 한 쌍이다.
  event("26T12:00-12:40", "치과");
  assert.equal(next(), 1);
  const [, ...parts] = cards()[0].text.split("\n\n");
  assert.equal(parts.length, 4);
  assert.match(parts[2], /^12월 26일 토요일\n.* 행사\n- 오후 2:00~2:40 치과$/);
  assert.equal(parts[3], "그 밖에 2쌍이 더 겹쳐요");
  // 같은 때 시작하는 둘은 읽을 때마다 차례가 바뀔 수 있다.
  state.events.reverse();
  assert.equal(next(), 1);
  assert.equal(state.db.all("SELECT * FROM talks").length, 1);
});

test("a day's overlap cards stop at the chosen number, yet come after other talk used it up", (t) => {
  const { state, pair, at, next } = calendar(t);
  for (let i = 0; i < 3; i++) countTalk(state.db, Date.now());
  for (const [i, hour] of ["10", "12", "14"].entries()) {
    pair("26T" + hour);
    assert.equal(next(), i + 1);
  }
  pair("26T16");
  assert.equal(next(), 3);
  assert.equal(at("24T23:59"), 3);
  assert.equal(at("25T00:01"), 4);
});

test("quiet hours and suggestions turned off hold it, and one that starts meanwhile is dropped", (t) => {
  const { state, pair, cards, at } = calendar(t);
  pair("24T10");
  pair("24T15", "면접");
  state.quiet = { start: 9 * 60, end: 11 * 60 };
  assert.equal(at("24T09:30"), 0);
  assert.equal(at("24T10:59"), 0);
  assert.equal(at("24T11:00"), 1);
  assert.match(
    cards()[0].text,
    /요\n\n12월 24일 목요일\n- 오후 3:00~3:40 면접/,
  );
  const enabled = (enabled: boolean) =>
    planAction(state.db, { action: "preferences", enabled, text: "" });
  enabled(false);
  pair("26T10");
  assert.equal(at("24T11:10"), 1);
  enabled(true);
  assert.equal(at("24T11:11"), 2);
});

test("a weekly overlap is the same one after the clocks change", (t) => {
  const { state, at } = calendar(t);
  state.timezone = "America/New_York";
  for (const [day, zone] of [
    ["08", "-05:00"],
    ["15", "-04:00"],
  ])
    for (const title of ["치과", "알파 회의"]) {
      const start = Date.parse(`2027-03-${day}T10:00${zone}`);
      const row = { id: title + day, title, at: start, end: start + minute };
      state.events.push(row);
    }
  assert.equal(at(Date.parse("2027-03-07T12:00-05:00")), 1);
  assert.equal(at(Date.parse("2027-03-14T12:00-04:00")), 1);
});

test("one that started while the calendar was being read is dropped", (t) => {
  const { state, pair, at } = calendar(t);
  pair("24T10");
  state.took = 2 * minute;
  assert.equal(at("24T10:01"), 0);
});

test("a told pair cut off by the limit of one read is not told again", (t) => {
  const { state, event, pair, move, at } = calendar(t);
  planAction(state.db, { action: "frequency", value: "more" });
  const [early] = pair("25T08");
  for (let n = 0; n < 55; n++)
    event(`25T${10 + Math.floor(n / 6)}:${n % 6}0`, "산책");
  event("26T10:00-10:40", "면접");
  event("26T10:20-10:30", "전화");
  const last = event("26T10:20-10:50", "알파 회의");
  assert.equal(at("24T09:00"), 1);
  // 꼭 60개면 모두 읽은 것이라, 마지막 일정을 옮긴 것도 안다.
  move(last, "26T09:45-09:55");
  assert.equal(at("24T09:01"), 1);
  move(last, "26T10:20-10:50");
  assert.equal(at("24T09:01"), 2);
  // 하나가 앞에 끼어 있는 동안 마지막 일정이 밀려난다. 남은 것과 같은 때 시작하는 일정이다.
  event("24T09:10", "산책");
  assert.equal(at("24T09:02"), 2);
  // 밀려나지 않은 쌍은 그대로 살핀다.
  move(early, "25T09:00-09:10");
  assert.equal(at("24T09:03"), 2);
  move(early, "25T08:00-08:40");
  assert.equal(at("24T09:04"), 3);
  assert.equal(at("24T09:11"), 3);
  // 61번째 일정은 앞의 하나가 시작해 60개 안에 들어오면 본다.
  event("26T10:30-11:00", "회식");
  assert.equal(at("24T09:12"), 3);
  assert.equal(at("25T08:01"), 4);
});

test("a core that cannot be read or opened for a while does not bring a told pair back", (t) => {
  const { state, event, pair, move, next } = calendar(t);
  planAction(state.db, { action: "frequency", value: "more" });
  const [dentist, meeting] = pair("26T10");
  assert.equal(next(), 1);
  for (const core of [null, { quiet: null, timezone: null }]) {
    settleCore(state.db, core);
    assert.equal(next(), 1);
  }
  dentist.sealed = meeting.sealed = true;
  assert.equal(next(), 1);
  dentist.sealed = meeting.sealed = false;
  assert.equal(next(), 1);
  // 다른 일정의 글을 풀지 못해도, 옮긴 쌍은 옮긴 것으로 본다.
  event("27T10:00-11:00", "면접", { sealed: true });
  move(dentist, "26T14:00-14:40");
  next();
  move(dentist, "26T10:00-10:40");
  assert.equal(next(), 2);
  // 같은 때 시작하고 끝나는 둘은 글을 풀지 못하면 똑같아 보인다.
  move(dentist, "26T10:20-10:50");
  assert.equal(next(), 3);
  for (const sealed of [true, false]) {
    dentist.sealed = meeting.sealed = sealed;
    assert.equal(next(), 3);
  }
});
