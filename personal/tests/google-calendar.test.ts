import assert from "node:assert/strict";
import * as fs from "node:fs";
import test from "node:test";
import type { CalendarEntry } from "../src/activity";
import { remember } from "../src/continuity";
import {
  type Google,
  type GoogleEvent,
  googleSoon,
  readGoogle,
  readGoogleEvent,
  wholeDay,
} from "../src/google-calendar";
import { type Event, prepareMeetings } from "../src/meeting-prep";
import { dashboard } from "../src/planner";
import { korea, mornings } from "./morning.test";

const minute = 60_000;
const google = (
  title: string,
  start: string,
  end: string,
  more: Partial<GoogleEvent> = {},
): GoogleEvent => ({
  ...{
    connection: "home/1",
    id: title,
    title,
    start,
    end,
    allDay: start.length === 10,
  },
  ...{ notes: "", people: [] },
  ...more,
});
/** 12월의 날과 시각. 구글은 시간대를 붙여 준다. */
const on = (time: string) => `2026-12-${time}:00+09:00`;
const own = (title: string, at: string, end?: string): CalendarEntry => ({
  ...{ title, at: korea(at), end: end ? korea(end) : null, allDay: false },
});
const day = (mine: CalendarEntry[], theirs: GoogleEvent[], missed = false) =>
  wholeDay(
    async () => mine,
    async () => ({ events: theirs, missed }),
  )(korea("23T00:00"), korea("24T00:00"), "Asia/Seoul");

test("the day holds both calendars in order, and an event in both or in two accounts once", async () => {
  const { entries } = await day(
    [
      own("치과", "23T15:00"),
      own("팀 회의", "23T10:00", "23T11:00"),
      { ...own("회의", "23T13:00"), unnamed: true },
      { ...own("회의", "23T17:00"), unnamed: true },
    ],
    [
      google("팀  회의 ", on("23T10:00"), on("23T11:00")),
      google("치과", "2026-12-23T06:00:00Z", "2026-12-23T07:00:00Z"),
      google("고객 통화", on("23T13:00"), on("23T14:00")),
      google("고객 통화", on("23T13:00"), on("23T14:00"), { id: "다른 계정" }),
      google("팀 회의", on("23T16:00"), on("23T17:00")),
      google("", on("23T18:00"), on("23T19:00")),
    ],
  );
  assert.deepEqual(
    entries.map(({ title, at }) => [title, (at - korea("23T00:00")) / minute]),
    [
      ["팀 회의", 600],
      ["고객 통화", 780],
      ["치과", 900],
      ["팀 회의", 960],
      ["회의", 1020],
      ["제목 없는 일정", 1080],
    ],
  );
});

test("an all-day event belongs to its own date, and yesterday's and tomorrow's stay out", async () => {
  const { entries } = await day(
    [],
    [
      google("어제", "2026-12-22", "2026-12-23"),
      google("휴가", "2026-12-23", "2026-12-24"),
      google("내일", "2026-12-24", "2026-12-25"),
      google("밤샘", on("22T22:00"), on("23T02:00")),
      google("어제 끝난 일", on("22T22:00"), on("23T00:00")),
    ],
  );
  assert.deepEqual(entries, [
    { ...own("밤샘", "22T22:00", "23T02:00") },
    { ...own("휴가", "23T00:00", "24T00:00"), allDay: true },
  ]);
});

test("the briefing still comes when Google cannot be read, and says so only beside other news", async (t) => {
  const { state, until, cards } = mornings(t);
  state.missed = true;
  await until("23T09:00");
  assert.deepEqual(cards(), []);
  state.entries = [own("팀 회의", "24T10:00")];
  await until("24T08:00");
  assert.match(
    cards()[0].text,
    /오늘 일정\n- 오전 10:00 팀 회의\n\n구글 캘린더를 다 읽지 못해 빠진 일정이 있을 수 있어요\.$/,
  );
});

test("a Google event gets one card for what it needs, also when the core's calendar has it too", (t) => {
  const { state } = mornings(t);
  const now = korea("23T09:40");
  t.mock.timers.setTime(now);
  remember(state.db, "a", "mail", "kim@example.com", "알파 견적서\n본문");
  remember(state.db, "b", "mail", "lee@example.com", "인사\n안녕하세요");
  const [start, end] = [on("23T10:00"), on("23T11:00")];
  const events = [
    google("알파 견적", start, end),
    google("알파 견적", start, end, { id: "다른 계정" }),
    google("둘이 보기", start, end, { people: ["lee@example.com"] }),
    google("모두 모임", start, end, {
      people: ["lee@example.com", "a@e.com", "b@e.com", "c@e.com"],
    }),
    google("알파 종일", "2026-12-23", "2026-12-24"),
    google("", start, end, { notes: "알파 견적서" }),
  ].flatMap(readGoogleEvent);
  const upcoming = {
    ...{ id: "own", at: korea("23T10:00"), end: null, placeIsText: true },
    ...{ titleFields: ["title"], values: '{"title":"알파 견적"}' },
  };
  const prepare = () =>
    prepareMeetings(state.db, { connected: false } as any, [upcoming], events);
  assert.equal(prepare(), true);
  assert.equal(prepare(), false);
  const titles = dashboard(state.db)
    .feed.filter(({ kind }) => kind === "meeting")
    .map(({ text }) => text.split("\n")[0]);
  assert.deepEqual(titles.sort(), [
    "오전 10:00 둘이 보기 준비물",
    "오전 10:00 알파 견적 준비물",
  ]);
});

test("an event in both calendars is prepared with what only Google knows", (t) => {
  const { state } = mornings(t);
  t.mock.timers.setTime(korea("23T09:40"));
  remember(state.db, "a", "mail", "kim@example.com", "견적서\n본문");
  const [event] = readGoogleEvent(
    google("주간 회의", on("23T10:00"), on("23T11:00"), {
      people: ["kim@example.com"],
    }),
  );
  const upcoming = {
    ...{ id: "own", at: korea("23T10:00"), end: null, placeIsText: true },
    ...{ titleFields: ["title"], values: '{"title":"주간 회의"}' },
  };
  const prepare = (events: Event[]) =>
    prepareMeetings(state.db, { connected: false } as any, [upcoming], events);
  assert.equal(prepare([]), false);
  assert.equal(prepare([event]), true);
  assert.equal(prepare([event]), false);
});

test("a meeting in two accounts is told once, also when the first account then fails", (t) => {
  const { state } = mornings(t);
  t.mock.timers.setTime(korea("23T09:40"));
  remember(state.db, "a", "mail", "kim@example.com", "알파 견적서\n본문");
  const [home, work] = ["home", "work"].flatMap((account) =>
    readGoogleEvent(
      google("알파 견적", on("23T10:00"), on("23T11:00"), {
        id: account,
        connection: account + "/1",
      }),
    ),
  );
  const prepare = (events: Event[]) =>
    prepareMeetings(state.db, { connected: false } as any, [], events);
  assert.equal(prepare([home, work]), true);
  assert.equal(prepare([work]), false);
  // 끝이 다르면 다른 회의다.
  const longer = google("알파 견적", on("23T10:00"), on("23T11:30"));
  assert.equal(prepare([work, ...readGoogleEvent(longer)]), true);
});

test("words of a video link or markup in the notes are not what the event is about", () => {
  const notes =
    '<a href="https://zoom.example/join">https://zoom.example</a>견적';
  const [event] = readGoogleEvent(
    google("알파", on("23T10:00"), on("23T11:00"), { notes }),
  );
  assert.equal(event.memo.trim(), "견적");
});

test("coming events are read behind the caller, every ten minutes", async () => {
  const asked: number[][] = [];
  const answers: Google[] = [
    {
      events: [
        google("알파", on("23T10:00"), on("23T11:00")),
        google("베타", on("23T10:00"), on("23T11:00"), {
          connection: "work/1",
        }),
      ],
      missed: false,
    },
    { events: [], missed: true },
  ];
  const soon = googleSoon(async (from, to) => {
    asked.push([from, to]);
    return answers[asked.length - 1];
  });
  const settle = () => new Promise((done) => setImmediate(done));
  const now = korea("23T09:30");
  const both = ["home/1", "work/1"];
  assert.deepEqual(soon(now, []).prep, []);
  assert.equal(asked.length, 0);
  assert.deepEqual(soon(now, both).prep, []);
  await settle();
  const titles = (connections: string[]) =>
    soon(now + 9 * minute, connections).prep.map(({ title }) => title);
  assert.deepEqual(titles(both), ["알파", "베타"]);
  // 연결을 해제하거나 그 자리에 다른 계정으로 로그인하면 먼저 읽어 둔 일정도 쓰지 않는다.
  assert.deepEqual(titles(["home/1"]), ["알파"]);
  assert.deepEqual(titles(["home/1", "work/2"]), ["알파"]);
  assert.equal(asked.length, 1);
  // 다음에 읽기 전까지 30분 앞으로 다가올 일정을 모두 덮는다.
  assert.ok(asked[0][1] >= now + 40 * minute);
  // 물을 것이 없으면 때가 되어도 읽지 않는다.
  soon(now + 10 * minute, both, false);
  assert.equal(asked.length, 1);
  soon(now + 10 * minute, both);
  await settle();
  assert.deepEqual(soon(now + 11 * minute, both).prep, []);
  assert.equal(asked.length, 2);
});

test("the core is asked with fixed code, and a failure or an unknown answer reads as unread", async (t) => {
  const dir = fs.mkdtempSync("/tmp/google-");
  const { PATH } = process.env;
  const warned = t.mock.method(console, "warn", () => {});
  t.after(() => {
    process.env.PATH = PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(dir + "/rakazo-core");
  const reply = (output: string, status = 0) =>
    fs.writeFileSync(
      dir + "/docker",
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${dir}/asked\necho '${output}'\nexit ${status}\n`,
      { mode: 0o755 },
    );
  process.env.PATH = dir + ":" + PATH;
  const me = "00000000-0000-4000-8000-000000000001";
  const read = (account = me) =>
    readGoogle(dir + "/personal", process.cwd(), account)(1000, 2000);
  const none = { events: [], missed: false };
  const found = {
    events: [google("알파", on("23T10:00"), on("23T11:00"))],
    missed: true,
  };
  reply(JSON.stringify(found));
  assert.deepEqual(await read(), none);
  fs.writeFileSync(dir + "/rakazo-core/compose.yaml", "");
  assert.deepEqual(await read("$(whoami)"), none);
  assert.equal(warned.mock.callCount(), 0);
  assert.deepEqual(await read(), found);
  const asked = fs.readFileSync(dir + "/asked", "utf8");
  const script = fs.readFileSync("ops/google-calendar.mjs", "utf8");
  assert.ok(asked.endsWith(script + `\n${me}\n1000\n2000\n`));
  for (const [output, status] of [
    [JSON.stringify(found), 1],
    ['{"events":[{"title":"알파"}],"missed":false}', 0],
    ["알파", 0],
  ] as const) {
    reply(output, status);
    assert.deepEqual(await read(), { ...none, unread: true });
  }
  const logged = warned.mock.calls.flatMap((call) => call.arguments);
  assert.deepEqual(logged, Array(3).fill("google calendar unavailable"));
});
