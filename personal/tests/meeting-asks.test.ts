import assert from "node:assert/strict";
import * as fs from "node:fs";
import test, { type TestContext } from "node:test";
import type { Upcoming } from "../src/activity";
import {
  type Google,
  type GoogleEvent,
  googleSoon,
  readStarted,
} from "../src/google-calendar";
import {
  askMeetings,
  eventLink,
  joinApproved,
  settleAsks,
} from "../src/meeting-asks";
import { phoneSignals, settleQuiet } from "../src/notices";
import { dashboard, planAction } from "../src/planner";
import { storeSetting } from "../src/settings";
import { Store } from "../src/store";
import { korea } from "./morning.test";

const minute = 60_000;
const link = "https://meet.google.com/abc-defg-hij";
const other = "https://meet.google.com/xyz-defg-hij";

/** 가상 시계로 도는 하루. 달력과 참가 서비스에는 정해 둔 것이 있다. */
function asks(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: korea("24T09:00") });
  const dir = fs.mkdtempSync("/tmp/asks-");
  const open = () => new Store(dir + "/personal.sqlite");
  const state = {
    db: open(),
    events: [] as { id: string; at: string; values: object | null }[],
    ready: true,
    current: undefined as
      { room: string; link: string; leaving: boolean } | undefined,
    joined: [] as string[],
    whileJoining: async () => {},
    whileReading: () => {},
    /** 참가 서비스가 요청을 받았는지. */
    accepted: true,
    readable: true,
    /** 구글 캘린더에 있는 것과, 지금 있는 연결. */
    google: { events: [], missed: false } as Google,
    connections: ["home/1"],
  };
  const google = async (from: number, to: number) => {
    const events = state.google.events.filter(
      ({ start, end }) => Date.parse(start) < to && Date.parse(end) >= from,
    );
    return { ...state.google, events };
  };
  const soon = googleSoon(google);
  t.after(() => {
    state.db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const event = (at: string, title: string, more: object = {}) => {
    const row = { id: title, at, values: { title, location: link, ...more } };
    state.events.push(row);
    return row;
  };
  const read = (): Upcoming[] =>
    state.events
      .map(({ at, values, ...row }) => ({
        ...{ ...row, at: korea(at), end: null, titleFields: ["title"] },
        placeIsText: true,
        values: values && JSON.stringify(values),
      }))
      .filter(({ at }) => at > Date.now() - 5 * minute);
  const join = () =>
    joinApproved(state.db, {
      ready: () => state.ready,
      current: () => state.current,
      calendar: async (withGoogle) => {
        const slow = async (from: number, to: number) => {
          state.whileReading();
          return google(from, to);
        };
        const core = async () => {
          const upcoming = state.readable ? read() : undefined;
          if (!withGoogle) state.whileReading();
          return { upcoming, google: state.connections };
        };
        return readStarted(core, withGoogle ? slow : undefined);
      },
      join: async (to, title) => {
        state.joined.push(to);
        await state.whileJoining();
        const room = state.db.createMeeting(title, false);
        if (state.accepted)
          state.db.write("UPDATE rooms SET bot='bot_a' WHERE id=?", room);
        return room;
      },
    });
  /** 회의 화면에서 직접 들어간다. bot은 참가 서비스가 요청을 받았는지다. */
  const enter = (to: string, bot: string | null = "bot_b") => {
    const room = state.db.createMeeting("직접", false);
    state.db.write("INSERT INTO meeting_links VALUES(?,?)", room, to);
    state.db.write("UPDATE rooms SET bot=? WHERE id=?", bot, room);
    state.current = { room, link: to, leaving: false };
    return room;
  };
  const cards = () =>
    dashboard(state.db).feed.filter((f) => f.kind === "attend");
  /** 그 시각에 달력을 읽고, 승인한 회의가 시작했으면 들어간다. */
  const at = async (time: string, upcoming: Upcoming[] | null = null) => {
    t.mock.timers.setTime(korea(time));
    // 뒤에서 읽은 구글 일정이 들어올 때까지 기다린다.
    soon(Date.now(), state.connections);
    await Promise.resolve();
    const { meetings } = soon(Date.now(), state.connections);
    askMeetings(state.db, upcoming ?? read(), meetings);
    await join();
    return cards();
  };
  const answer = (to: string, id = cards()[0].id) =>
    planAction(state.db, { action: "attend", id, to });
  const phone = () =>
    phoneSignals(state.db, true).find(([kind]) => kind === "attend:")?.[1];
  const reopen = () => {
    state.db.db.close();
    state.db = open();
    settleAsks(state.db);
  };
  return { state, event, join, enter, cards, at, answer, phone, reopen };
}

test("a link is found in the place first, and only when it is certain", () => {
  const find = (values: object | null, placeIsText = true) =>
    eventLink({
      ...{ id: "a", at: 0, end: null, titleFields: [], placeIsText },
      values: values && JSON.stringify(values),
    });
  assert.equal(find({ location: "meet.google.com/ABC-defg-hij" }), link);
  assert.equal(find({ notes: `참가: ${link}?authuser=0\n${link}` }), link);
  assert.equal(find({ location: link, notes: other }), link);
  assert.equal(find({ notes: link + " " + other }), null);
  assert.equal(find({ location: link }, false), null);
  for (const notes of [
    "https://zoom.us/j/123",
    "https://notmeet.google.com/abc-defg-hij",
    "https://meet.google.com/abc-defg-hijk",
    "https://example.com/meet.google.com/abc-defg-hij",
  ])
    assert.equal(find({ notes }), null, notes);
  assert.equal(find(null), null);
});

test("ten minutes before the start it asks, and joins once when approved", async (t) => {
  const { state, event, join, cards, at, answer, phone } = asks(t);
  event("24T10:00", "주간 회의");
  event("24T10:00", "링크 없는 회의", { location: "3층" });
  assert.equal((await at("24T09:49")).length, 0);
  const [card] = await at("24T09:50");
  assert.equal(card.text, "오전 10:00 주간 회의에 들어갈까요?");
  assert.equal(card.ask, "asked");
  assert.equal(phone(), card.id);
  answer("join");
  answer("join");
  assert.equal(cards()[0].ask, "approved");
  assert.equal(phone(), null);
  await at("24T09:59");
  assert.deepEqual(state.joined, []);
  // 요청하는 동안 다음 확인이 겹쳐도 한 번만 보낸다.
  state.whileJoining = async () => {
    assert.equal(cards()[0].ask, "joining");
    await join();
  };
  await at("24T10:00");
  await at("24T10:01");
  assert.deepEqual(state.joined, [link]);
  assert.equal(cards()[0].ask, "done");
  const kept = state.db.all("SELECT link FROM meeting_asks");
  assert.deepEqual(
    kept.map((k) => k.link),
    [""],
  );
});

test("no answer, a skip or a cancelled approval never joins", async (t) => {
  const { state, event, cards, at, answer } = asks(t);
  event("24T10:00", "답 없음");
  const [card] = await at("24T09:55");
  await at("24T10:00");
  assert.equal(cards().length, 0);
  assert.throws(() => answer("join", card.id), /이미 시작했거나/);
  event("24T11:00", "건너뜀");
  await at("24T10:55");
  answer("skip");
  assert.equal(cards().length, 0);
  event("24T12:00", "취소");
  await at("24T11:55");
  answer("join");
  answer("skip");
  for (const time of ["24T11:56", "24T12:00", "24T12:01"]) await at(time);
  assert.equal(cards().length, 0);
  assert.deepEqual(state.joined, []);
});

test("starting ends the question even before the calendar is read again", async (t) => {
  const { event, cards, at, answer } = asks(t);
  event("24T10:00", "주간 회의");
  const [card] = await at("24T09:55");
  t.mock.timers.setTime(korea("24T10:00"));
  assert.equal(cards()[0].ask, null);
  assert.throws(() => answer("join", card.id), /이미 시작했거나/);
});

test("a moved, relinked or cancelled meeting withdraws the approval", async (t) => {
  const { state, event, cards, at, answer } = asks(t);
  const row = event("24T10:00", "주간 회의");
  await at("24T09:51");
  answer("join");
  row.at = "24T10:02";
  assert.equal((await at("24T09:52"))[0].ask, "asked");
  answer("join");
  row.values.location = other;
  assert.equal((await at("24T09:53"))[0].ask, "asked");
  assert.equal(cards().length, 1);
  answer("join");
  Object.assign(row.values, { status: "cancelled" });
  assert.equal((await at("24T09:54")).length, 0);
  await at("24T10:02");
  assert.deepEqual(state.joined, []);
});

test("an unread calendar or a sealed event keeps the approval", async (t) => {
  const { state, event, at, answer } = asks(t);
  const row = event("24T10:00", "주간 회의");
  await at("24T09:51");
  answer("join");
  assert.equal(askMeetings(state.db, undefined), false);
  const { values } = row;
  Object.assign(row, { values: null });
  await at("24T09:53");
  // 들어가기 직전에는 확인될 때까지 기다린다.
  await at("24T10:00");
  Object.assign(row, { values });
  state.readable = false;
  await at("24T10:01");
  assert.deepEqual(state.joined, []);
  state.readable = true;
  await at("24T10:02");
  assert.deepEqual(state.joined, [link]);
});

test("a change after the last look before the start is still seen", async (t) => {
  for (const change of [
    { status: "cancelled" },
    { location: other },
    { at: "24T10:30" },
  ]) {
    const { state, event, cards, at, answer } = asks(t);
    const row = event("24T10:00", "주간 회의");
    await at("24T09:59");
    answer("join");
    if ("at" in change) Object.assign(row, change);
    else Object.assign(row.values, change);
    await at("24T10:00");
    assert.deepEqual([state.joined, cards()], [[], []]);
    t.mock.timers.reset();
  }
});

test("a meeting put back where it was is asked again on a new card", async (t) => {
  const { state, event, cards, at, answer } = asks(t);
  const row = event("24T10:00", "주간 회의");
  const [old] = await at("24T09:51");
  answer("join");
  row.at = "24T10:01";
  await at("24T09:52");
  row.at = "24T10:00";
  const [card] = await at("24T09:53");
  assert.equal(cards().length, 1);
  assert.equal(card.ask, "asked");
  assert.throws(() => answer("join", old.id), /바뀐 회의/);
  answer("join");
  await at("24T10:00");
  assert.deepEqual(state.joined, [link]);
});

test("cards name the room, and forget it once answered", async (t) => {
  const { event, at, answer, cards } = asks(t);
  event("24T10:00", "주간 회의");
  event("24T10:00", "주간 회의", { location: other });
  const both = await at("24T09:55");
  assert.deepEqual(both.map((c) => c.link).sort(), [link, other]);
  answer("skip", both[0].id);
  assert.equal(cards().length, 1);
});

test("a request the service never took is told, and not sent again", async (t) => {
  const { state, event, cards, at, answer } = asks(t);
  event("24T10:00", "가 회의");
  await at("24T09:55");
  answer("join");
  state.accepted = false;
  await at("24T10:00");
  assert.equal(cards()[0].ask, "joining");
  const { room } = state.db.one("SELECT room FROM meeting_asks");
  state.db.status(room, "failed", "참가 요청을 확인할 수 없어요.");
  await at("24T10:01");
  await at("24T10:02");
  assert.equal(cards()[0].ask, "failed");
  assert.match(cards()[0].text, /참가 요청을 확인할 수 없어요/);
  assert.deepEqual(state.joined, [link]);
});

test("the same meeting on two events is asked and joined once", async (t) => {
  const { state, event, at, answer } = asks(t);
  event("24T10:00", "주간 회의");
  event("24T10:00", "주간 회의 (사본)");
  assert.equal((await at("24T09:55")).length, 1);
  answer("join");
  await at("24T10:00");
  assert.deepEqual(state.joined, [link]);
});

test("an approval does not pass to another event with the same link and time", async (t) => {
  const { state, event, at, answer } = asks(t);
  event("24T10:00", "주간 회의");
  await at("24T09:55");
  answer("join");
  state.events = [];
  event("24T10:00", "면접");
  assert.equal((await at("24T10:00")).length, 0);
  assert.deepEqual(state.joined, []);
});

test("what changes while the calendar is read is seen before joining", async (t) => {
  const { state, event, enter, at, answer } = asks(t);
  event("24T10:00", "주간 회의");
  await at("24T09:55");
  answer("join");
  // 읽는 사이에 다른 회의에 들어가면 끝나기를 기다린다.
  state.whileReading = () => void enter(other);
  assert.equal((await at("24T10:00"))[0].ask, "approved");
  state.current = undefined;
  // 읽는 사이에 5분이 지나면 들어가지 않는다.
  state.whileReading = () => t.mock.timers.setTime(korea("24T10:05"));
  await at("24T10:04");
  assert.equal((await at("24T10:06"))[0].ask, "failed");
  assert.deepEqual(state.joined, []);
});

test("a meeting joined by hand while the calendar is read is not joined again", async (t) => {
  for (const leaving of [false, true]) {
    const { state, event, enter, at, answer } = asks(t);
    event("24T10:00", "주간 회의");
    await at("24T09:55");
    answer("join");
    state.whileReading = () => {
      enter(link);
      state.current!.leaving = leaving;
    };
    assert.equal((await at("24T10:00"))[0].ask, "done");
    state.current = undefined;
    await at("24T10:01");
    assert.deepEqual(state.joined, []);
    t.mock.timers.reset();
  }
});

test("a meeting joined by hand and left between two looks is not joined again", async (t) => {
  const { state, event, enter, at, answer } = asks(t);
  event("24T10:00", "주간 회의");
  await at("24T09:55");
  answer("join");
  state.ready = false;
  await at("24T10:00");
  state.db.status(enter(link), "done");
  Object.assign(state, { ready: true, current: undefined });
  assert.equal((await at("24T10:01"))[0].ask, "done");
  assert.deepEqual(state.joined, []);
});

test("two meetings ten minutes apart in one room are each joined", async (t) => {
  const { state, event, at, answer } = asks(t);
  event("24T10:00", "가 회의");
  event("24T10:10", "나 회의");
  await at("24T09:55");
  answer("join");
  await at("24T10:00");
  const { room } = state.db.one("SELECT room FROM meeting_asks");
  state.db.write("INSERT INTO meeting_links VALUES(?,?)", room, link);
  const [next] = (await at("24T10:01")).filter((c) => c.ask === "asked");
  answer("join", next.id);
  state.current = { room, link, leaving: true };
  await at("24T10:10");
  state.db.status(room, "done");
  state.current = undefined;
  await at("24T10:11");
  assert.deepEqual(state.joined, [link, link]);
});

test("a meeting joined by hand that the service never took is told", async (t) => {
  const { state, event, enter, at, answer } = asks(t);
  event("24T10:00", "주간 회의");
  await at("24T09:55");
  answer("join");
  const room = enter(link, null);
  assert.equal((await at("24T10:00"))[0].ask, "joining");
  state.db.status(room, "failed", "참가 요청을 확인할 수 없어요.");
  assert.equal((await at("24T10:01"))[0].ask, "failed");
  assert.deepEqual(state.joined, []);
});

test("asks and their cards are kept for seven days, other cards longer", async (t) => {
  const { state, event, at } = asks(t);
  event("24T10:00", "주간 회의");
  await at("24T09:55");
  state.db.write(
    "INSERT INTO briefings(id,text,at,kind) VALUES('b','브리핑',?,'morning')",
    Date.now(),
  );
  const kept = () => [
    state.db.all("SELECT kind FROM briefings").map(({ kind }) => kind),
    state.db.all("SELECT id FROM meeting_asks").length,
  ];
  await at("31T09:50");
  assert.deepEqual(kept(), [["attend", "morning"], 1]);
  await at("31T10:01");
  assert.deepEqual(kept(), [["morning"], 0]);
});

test("quiet hours, no proactive talk and the daily limit ask nothing", async (t) => {
  const { state, event, at } = asks(t);
  const quiet = { start: 0, end: 600, timezone: "Asia/Seoul" };
  event("24T09:30", "이른 회의");
  settleQuiet(state.db, { quiet, timezone: "Asia/Seoul" });
  assert.equal((await at("24T09:25")).length, 0);
  settleQuiet(state.db, { quiet: null, timezone: "Asia/Seoul" });
  storeSetting(state.db, "proactive", "off");
  assert.equal((await at("24T09:26")).length, 0);
  storeSetting(state.db, "proactive", "on");
  storeSetting(state.db, "frequency", "less");
  assert.equal((await at("24T09:27")).length, 1);
  event("24T11:00", "둘째 회의");
  await at("24T09:30");
  assert.equal((await at("24T10:55")).length, 0);
});

test("already in it counts as joined, and another meeting is waited out", async (t) => {
  const { state, event, enter, cards, at, answer } = asks(t);
  // 같은 주소를 쓰는 앞 회의가 이어지고 있다.
  enter(link);
  event("24T10:00", "가 회의");
  await at("24T09:55");
  answer("join");
  await at("24T10:00");
  assert.equal(cards()[0].ask, "done");
  assert.deepEqual(state.joined, []);
  // 같은 주소의 다음 회의는 앞 회의에서 다 나온 뒤에 새로 들어간다.
  event("24T11:00", "나 회의");
  await at("24T10:55");
  answer("join");
  state.current!.leaving = true;
  await at("24T11:00");
  assert.equal(cards()[0].ask, "approved");
  state.current = undefined;
  await at("24T11:04");
  assert.deepEqual(state.joined, [link]);
});

test("an approval still waiting after the start can be cancelled", async (t) => {
  const { state, event, enter, cards, at, answer } = asks(t);
  event("24T10:00", "가 회의");
  await at("24T09:55");
  answer("join");
  enter(other);
  await at("24T10:02");
  assert.equal(cards()[0].ask, "approved");
  answer("skip");
  assert.equal(cards().length, 0);
  state.current = undefined;
  await at("24T10:03");
  assert.deepEqual(state.joined, []);
});

test("what kept it out is told once", async (t) => {
  const { state, event, cards, at, answer, reopen } = asks(t);
  event("24T10:00", "가 회의");
  await at("24T09:55");
  answer("join");
  state.ready = false;
  await at("24T10:04");
  assert.equal(cards()[0].ask, "approved");
  await at("24T10:05");
  assert.equal(cards()[0].ask, "failed");
  assert.match(cards()[0].text, /가 회의에 들어가지 못했어요. 제시간에/);
  // 참가를 요청하다 서버가 꺼지면 다시 요청하지 않는다.
  state.ready = true;
  event("24T11:00", "나 회의");
  await at("24T10:55");
  answer("join");
  const [{ id }] = cards();
  state.db.write("UPDATE meeting_asks SET state='joining' WHERE id=?", id);
  reopen();
  await at("24T11:01");
  assert.match(cards()[0].text, /서버가 다시 시작됐어요/);
  assert.deepEqual(state.joined, []);
  const told = state.db.all("SELECT 1 FROM messages WHERE room='home'");
  assert.equal(told.length, 2);
});

/** 구글 캘린더의 일정. 화상 회의 주소는 본체가 장소 칸에 넣어 준다. */
const google = (time: string, more: Partial<GoogleEvent> = {}): GoogleEvent => {
  const start = `2026-12-${time}:00+09:00`;
  return {
    ...{ connection: "home/1", id: "g", title: "고객 통화", start, end: start },
    ...{ allDay: false, notes: "", people: [], meeting: link, ...more },
  };
};

test("a Google meeting is asked and joined once, also when the core has it too", async (t) => {
  const { state, event, at, answer } = asks(t);
  event("24T11:00", "고객 통화");
  state.google.events = [
    google("24T10:00"),
    google("24T10:00", { connection: "work/1" }),
    google("24T10:00", { id: "장소만", meeting: "", place: "3층" }),
    google("24T10:00", { id: "옛 본체", meeting: undefined }),
    google("24T11:00"),
  ];
  state.connections.push("work/1");
  const [card, ...rest] = await at("24T09:55");
  assert.equal(card.text, "오전 10:00 고객 통화에 들어갈까요?");
  assert.equal(rest.length, 0);
  answer("join");
  await at("24T10:00");
  await at("24T10:01");
  assert.deepEqual(state.joined, [link]);
  assert.equal(
    (await at("24T10:55")).filter((c) => c.ask === "asked").length,
    1,
  );
});

test("a Google meeting changed, declined or disconnected before the start is not joined", async (t) => {
  const changes: ((state: {
    google: Google;
    connections: string[];
  }) => void)[] = [
    (s) => (s.google = { events: [], missed: false }),
    (s) => (s.google.events = [google("24T10:30")]),
    (s) => (s.google.events = [google("24T10:00", { meeting: other })]),
    // Zoom으로 바꾸고 메모에 옛 Meet 주소가 남았다.
    (s) =>
      (s.google.events = [
        google("24T10:00", { meeting: "https://zoom.us/j/1", notes: link }),
      ]),
    (s) => (s.connections = ["home/2"]),
    (s) => (s.connections = []),
  ];
  for (const change of changes) {
    const { state, cards, at, answer } = asks(t);
    state.google.events = [google("24T10:00")];
    await at("24T09:55");
    answer("join");
    change(state);
    await at("24T10:00");
    assert.deepEqual([state.joined, cards()], [[], []]);
    t.mock.timers.reset();
  }
});

test("Google that cannot be read keeps the approval, and is waited for before joining", async (t) => {
  for (const broken of [{ missed: true }, { missed: false, unread: true }]) {
    const { state, cards, at, answer } = asks(t);
    const events = [google("24T10:20")];
    state.google = { events, missed: false };
    await at("24T10:10");
    answer("join");
    state.google = { events: [], ...broken } as Google;
    // 10분이 지나 다시 읽었는데 읽지 못했다.
    assert.equal((await at("24T10:20"))[0].ask, "approved");
    assert.deepEqual(state.joined, []);
    // 다른 달력을 읽지 못해도 그 일정이 보이면 들어간다.
    state.google = { events, missed: true };
    await at("24T10:22");
    assert.deepEqual(state.joined, [link]);
    assert.equal(cards()[0].ask, "done");
    t.mock.timers.reset();
  }
});

test("an approved Google meeting outlives a restart, before Google is read again", async (t) => {
  const { state, cards, at, answer } = asks(t);
  state.google.events = [google("24T10:00")];
  await at("24T09:55");
  answer("join");
  const soon = googleSoon(async () => state.google);
  const { meetings } = soon(Date.now(), state.connections, false);
  askMeetings(state.db, [], meetings);
  assert.equal(cards()[0].ask, "approved");
});

test("a connection ended while Google is slow is seen before joining", async (t) => {
  const { state, cards, at, answer } = asks(t);
  state.google.events = [google("24T10:00")];
  await at("24T09:55");
  answer("join");
  state.whileReading = () => void (state.connections = []);
  await at("24T10:00");
  assert.deepEqual([state.joined, cards()], [[], []]);
});

test("signing in again asks again, though another account cannot be read", async (t) => {
  const { state, cards, at, answer } = asks(t);
  state.connections = ["home/1", "work/1"];
  state.google.events = [google("24T10:10")];
  await at("24T09:55");
  await at("24T10:00");
  answer("join");
  state.connections = ["home/2", "work/1"];
  const events = [google("24T10:10", { connection: "home/2" })];
  state.google = { events, missed: true };
  assert.deepEqual(
    (await at("24T10:05")).map(({ ask }) => ask),
    ["asked"],
  );
  answer("join");
  await at("24T10:10");
  assert.deepEqual([state.joined, cards()[0].ask], [[link], "done"]);
});

test("a Google meeting without a title, or with its link in the place or the memo, is asked", async (t) => {
  const { state, at } = asks(t);
  state.google.events = [
    google("24T10:00", { title: " " }),
    google("24T10:01", { title: "장소", meeting: "", place: link }),
    google("24T10:02", { title: "메모", meeting: "", notes: link }),
  ];
  const texts = (await at("24T09:55")).map(({ text }) => text);
  assert.deepEqual(texts.sort(), [
    "오전 10:00 제목 없는 일정에 들어갈까요?",
    "오전 10:01 장소에 들어갈까요?",
    "오전 10:02 메모에 들어갈까요?",
  ]);
});

test("a Google meeting seen moved or relinked is asked again, though another account cannot be read", async (t) => {
  for (const [changed, start] of [
    [google("24T10:10", { meeting: other }), "24T10:10"],
    [google("24T10:12"), "24T10:12"],
  ] as const) {
    const { state, cards, at, answer } = asks(t);
    state.google.events = [google("24T10:10")];
    await at("24T09:55");
    await at("24T10:00");
    answer("join");
    state.google = { events: [changed], missed: true };
    const asked = await at("24T10:05");
    assert.deepEqual(
      asked.map(({ ask }) => ask),
      ["asked"],
    );
    answer("join");
    await at(start);
    assert.deepEqual(state.joined, [changed.meeting]);
    assert.equal(cards().length, 1);
    t.mock.timers.reset();
  }
});

test("another calendar says nothing about a meeting whose own calendar cannot be read", async (t) => {
  for (const start of ["24T10:10", "24T10:40"]) {
    const { state, cards, at, answer } = asks(t);
    state.google.events = [google("24T10:10", { calendar: "a" })];
    await at("24T09:55");
    await at("24T10:00");
    answer("join");
    const events = [google(start, { calendar: "b" })];
    state.google = { events, missed: true };
    for (const time of ["24T10:05", "24T10:10"]) {
      await at(time);
      assert.deepEqual([cards()[0].ask, state.joined], ["approved", []]);
    }
    t.mock.timers.reset();
  }
});

test("a change in the approved calendar counts, though an old copy is left in another", async (t) => {
  for (const change of [
    { meeting: "https://zoom.us/j/1" },
    // 들어가기 직전에 읽는 범위 밖으로 옮겨 조회 결과에서 빠진다.
    google("24T10:40", { calendar: "a" }),
  ]) {
    const { state, cards, at, answer } = asks(t);
    const mine = google("24T10:00", { calendar: "a" });
    const copy = google("24T10:00", { calendar: "b" });
    state.google.events = [mine, copy];
    await at("24T09:55");
    answer("join");
    state.google = { events: [{ ...mine, ...change }, copy], missed: false };
    await at("24T10:00");
    assert.deepEqual([state.joined, cards()], [[], []]);
    t.mock.timers.reset();
  }
});
