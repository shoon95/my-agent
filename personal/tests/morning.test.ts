import assert from "node:assert/strict";
import * as fs from "node:fs";
import test, { type TestContext } from "node:test";
import { type CalendarEntry, readCalendar } from "../src/activity";
import { invalidateContext, pruneTransient, remember } from "../src/continuity";
import { countTalk, talksLeft } from "../src/frequency";
import { phoneSignals, settleQuiet } from "../src/notices";
import { addNote, dashboard, planAction, reviewWithMail } from "../src/planner";
import type { Written } from "../src/promises";
import { setting, storeSetting, wake } from "../src/settings";
import { Mailbox } from "../src/sources";
import { Store } from "../src/store";
import {
  type SentAsk,
  saveSentRead,
  sentAsk,
  type Unanswered,
} from "../src/unanswered";

const minute = 60_000;
export const korea = (time: string) => Date.parse(`2026-12-${time}:00+09:00`);
const event = (
  title: string,
  at: string,
  allDay = false,
  end?: string,
): CalendarEntry => ({
  title,
  at: korea(at),
  end: end ? korea(end) : null,
  allDay,
});

/** 가상 시계로 도는 아침. 메일함, 달력, 모델 자리에는 정해 둔 것이 있다. */
export function mornings(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: korea("23T07:00") });
  const dir = fs.mkdtempSync("/tmp/morning-");
  const open = () => new Store(dir + "/personal.sqlite");
  const state = {
    db: open(),
    mail: [] as [sender: string, title: string][],
    /** 답이 없는 보낸 메일. */
    sent: [] as Unanswered[],
    /** 약속을 찾을 보낸 메일. */
    written: [] as Written[],
    asks: [] as (SentAsk | undefined)[],
    entries: [] as CalendarEntry[],
    /** 읽지 못한 구글 캘린더가 있다. */
    missed: false,
    asked: [] as { at: number; reason: string }[],
    input: {} as any,
    /** null이면 모델이 답하지 않는다. */
    answer: (() => ({})) as null | ((input: any) => object | string),
    reads: 0,
    checks: 0,
  };
  // 보낸 메일도 읽는다는 안내는 이미 받았다.
  saveSentRead(state.db, { at: korea("01T00:00"), ids: [] });
  t.after(() => {
    state.db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const mailbox = {
    version: 0,
    status: () => ({ connected: true, busy: false }) as any,
    check: async (_?: object, ask?: SentAsk) => {
      state.checks++;
      state.asks.push(ask);
      for (const [sender, title] of state.mail)
        if (remember(state.db, title, "mail", sender, title + "\n본문"))
          wake(state.db);
      if (!ask) return [];
      const waiting = state.sent.filter(
        ({ id, at }) =>
          ask.since <= at && at < ask.until && !ask.done.includes(id),
      );
      return [
        ...waiting,
        ...state.written.filter(
          (x) => x.at >= ask.after && !ask.read.includes(x.mail),
        ),
      ];
    },
  };
  const calendar = async () => {
    state.reads++;
    return { entries: state.entries, missed: state.missed };
  };
  const review = () => reviewWithMail(state.db, mailbox, Date.now(), calendar);
  const work = () => {
    const job = state.answer && state.db.claim("server");
    if (!job) return;
    const input = JSON.parse(job.request);
    state.asked.push({ at: Date.now(), reason: input.reason });
    state.input = input;
    const answer = state.answer!(input);
    const result = { note: "", later: "", minutes: 0, replyMails: [] };
    const failed = typeof answer === "string";
    const text = failed ? answer : JSON.stringify({ ...result, ...answer });
    state.db.finish(job.id, job.lease, text, failed);
  };
  const cards = () =>
    dashboard(state.db)
      .feed.filter((f) => f.kind === "morning")
      .reverse();
  /** 그 시각에 확인하고, 지금까지 온 브리핑의 수를 준다. */
  const at = async (time: string | number) => {
    t.mock.timers.setTime(typeof time === "string" ? korea(time) : time);
    await review();
    work();
    return cards().length;
  };
  /** 그때까지 5분마다 확인한다. */
  const until = async (time: string) => {
    while (Date.now() < korea(time)) await at(Date.now() + 5 * minute);
  };
  const reopen = () => {
    state.db.db.close();
    state.db = open();
  };
  const quiet = (end: number, start = 0) =>
    settleQuiet(state.db, {
      quiet: { start: start * 60, end: end * 60, timezone: "Asia/Seoul" },
      timezone: "Asia/Seoul",
    });
  return { state, review, at, until, cards, reopen, quiet };
}

/** 폰이 받는 신호. 중요 메일, 비서의 제안, 회의 전 준비물, 아침 브리핑 자리는 비어 있어도 늘 있다. */
export const signals = (...between: unknown[]) => [
  ["", null],
  ...between,
  ["suggestion:", null],
  ["meeting:", null],
  ["attend:", null],
  ["morning:", null],
];

test("one short card a day lists today's events, the mail to answer and what is left to do", async (t) => {
  const { state, until, cards } = mornings(t);
  assert.equal(dashboard(state.db).morning, "8");
  state.entries = [
    event("새벽에 끝난 출장", "22T10:00", false, "23T01:00"),
    event("지금 끝난 일", "23T07:00", false, "23T08:00"),
    event("서버 이전", "22T22:00", false, "23T09:00"),
    event("휴가", "23T00:00", true, "23T07:00"),
    event("팀\n회의", "23T10:00"),
    event("치과", "23T15:30"),
    event("저녁", "23T19:00"),
  ];
  state.mail = [
    ["ad@example.com", "광고"],
    ["kim@example.com", "견적서 확인"],
    ["lee@example.com", "일정 조율"],
  ];
  // 모델이 고른 순서대로 쓰고, 자료에 없는 번호와 겹친 번호는 버린다.
  state.answer = ({ updates }) => {
    const [first, second] = ["일정 조율", "견적서 확인"].map(
      (title) => updates.findIndex((u: any) => u.body.startsWith(title)) + 1,
    );
    return { replyMails: [first, 9, first, second, 0, "x"] };
  };
  state.db.saveTask("기한 없는 일", "");
  state.db.saveTask("다음 주 일", "2026-12-30");
  state.db.saveTask("발표 자료", "2026-12-23");
  state.db.saveTask("끝낸 일", "2026-12-23");
  state.db.write("UPDATE tasks SET done=1 WHERE title='끝낸 일'");
  const later = { action: "later", text: "계약서" };
  planAction(state.db, { ...later, at: korea("23T16:00") });
  planAction(state.db, { ...later, text: "내일 일", at: korea("24T09:00") });
  const left = talksLeft(state.db, Date.now());
  await until("23T07:55");
  assert.deepEqual([cards(), state.reads], [[], 0]);
  await until("23T08:00");
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].at, korea("23T08:00"));
  assert.equal(
    cards()[0].text,
    `12월 23일 수요일 아침 브리핑

오늘 일정
- 진행 중 서버 이전
- 종일 휴가
- 오전 10:00 팀 회의
- 그 밖에 2개

답할 메일
- 일정 조율 · lee@example.com
- 견적서 확인 · kim@example.com

할 일
- 발표 자료 · 2026-12-23
- 계약서 · 오후 4:00에 다시 보기
- 다음 주 일 · 2026-12-30
- 그 밖에 1개`,
  );
  assert.equal(talksLeft(state.db, Date.now()), left - 1);
  const said = state.db.all("SELECT text FROM messages WHERE room='home'");
  assert.equal(said.map((m) => m.text).join(), cards()[0].text);
  await until("24T08:00");
  // 어제 살핀 메일은 다시 묻지 않는다.
  assert.equal(cards().length, 2);
  assert.doesNotMatch(cards()[1].text, /답할 메일/);
  assert.equal(state.asked.filter((a) => a.reason === "morning").length, 1);
});

test("nothing to tell sends nothing and leaves the 9 o'clock check as it was", async (t) => {
  const { state, until, cards } = mornings(t);
  state.mail = [["ad@example.com", "광고"]];
  planAction(state.db, { action: "goal", text: "운동" });
  await until("23T09:00");
  assert.deepEqual(cards(), []);
  assert.equal(talksLeft(state.db, Date.now()), 3);
  assert.deepEqual(state.asked.slice(-3), [
    { at: korea("23T08:00"), reason: "morning" },
    // 답할 메일만 골랐으므로 새 메일은 다음 확인이 살핀다.
    { at: korea("23T08:15"), reason: "news" },
    { at: korea("23T09:00"), reason: "news" },
  ]);
});

for (const [name, early, stop] of [
  // 다시 물어도 끝내 실패하면 10분을 채우지 않고 보낸다.
  ["fails", 1, (day) => (day.state.answer = () => "모델 오류")],
  ["never answers", 0, () => {}],
  // 메일 연결을 해제하면 그 메일을 담은 작업도 사라진다.
  ["loses its mail", 1, (day) => invalidateContext(day.state.db)],
] as [string, number, (day: ReturnType<typeof mornings>) => unknown][])
  test(`the facts still go when the model ${name}`, async (t) => {
    const day = mornings(t);
    const { state, at, cards, reopen } = day;
    state.mail = [["kim@example.com", "견적서 확인"]];
    state.entries = [event("팀 회의", "23T10:00")];
    state.answer = null;
    assert.equal(await at("23T08:00"), 0);
    stop(day);
    // 기다리는 사이에 서버를 다시 켜도 하나만 온다.
    reopen();
    for (let m = 1; m < 9; m++) await at("23T08:0" + m);
    assert.equal(await at("23T08:09"), early);
    assert.equal(await at("23T08:10"), 1);
    assert.equal(dashboard(state.db).feed.length, 1);
    assert.match(cards()[0].text, /브리핑\n\n오늘 일정\n- 오전 10:00 팀 회의$/);
    // 그 뒤에 온 답이 두 번째 카드가 되지 않는다.
    state.answer = () => ({ replyMails: [1] });
    assert.equal(await at("23T08:12"), 1);
  });

test("a server back before noon still sends it once, and later it waits for the next day", async (t) => {
  const { state, at, reopen } = mornings(t);
  state.entries = [event("팀 회의", "23T10:00")];
  assert.equal(await at("23T12:00"), 0);
  assert.equal(await at("24T11:59"), 1);
  reopen();
  assert.equal(await at("24T11:59"), 1);
  // 정오 전에 시작했으면 모델의 답이 정오를 넘겨도 보낸다.
  state.mail = [["kim@example.com", "견적서 확인"]];
  state.answer = null;
  assert.equal(await at("25T11:59"), 1);
  assert.equal(await at("25T12:09"), 2);
  // 어제 묻던 메일의 답이 늦게 와도 오늘 카드가 하나 더 생기지 않는다.
  state.mail = [["lee@example.com", "일정 조율"]];
  assert.equal(await at("26T08:00"), 2);
  state.answer = () => ({ replyMails: [1] });
  assert.equal(await at("27T08:00"), 3);
});

test("quiet hours put it off until they end, also past noon", async (t) => {
  const { state, at, quiet } = mornings(t);
  state.entries = [event("팀 회의", "23T10:00")];
  quiet(8.5);
  assert.equal(await at("23T08:29"), 0);
  assert.equal(await at("23T08:30"), 1);
  quiet(13);
  assert.equal(await at("24T12:59"), 1);
  assert.equal(await at("24T13:00"), 2);
  assert.equal(await at("25T14:00"), 2);
  // 모델을 기다리는 사이에 시작된 방해 금지도 지킨다.
  quiet(1);
  state.mail = [["kim@example.com", "견적서 확인"]];
  state.answer = () => (quiet(9, 8.5), { replyMails: [1] });
  assert.equal(await at("26T08:30"), 2);
  assert.equal(await at("26T09:00"), 3);
});

test("the hour can be moved or turned off, and follows the account's time zone", async (t) => {
  const { state, at, cards } = mornings(t);
  state.entries = [event("팀 회의", "23T10:00")];
  const choose = (value: unknown) =>
    planAction(state.db, { action: "morning", value });
  for (const bad of ["12", "4", 8, undefined, ""])
    assert.throws(() => choose(bad), /다시 선택/);
  choose("10");
  assert.equal(await at("23T09:59"), 0);
  assert.equal(await at("23T10:00"), 1);
  choose("off");
  assert.equal(dashboard(state.db).morning, "off");
  assert.equal(await at("24T10:00"), 1);
  choose("8");
  const suggest = (enabled: boolean) =>
    planAction(state.db, { action: "preferences", enabled, text: "" });
  suggest(false);
  assert.equal(await at("24T10:05"), 1);
  assert.equal(state.reads, 1);
  suggest(true);
  storeSetting(state.db, "timezone", "America/New_York");
  assert.equal(await at("25T21:59"), 1);
  assert.equal(await at("25T22:00"), 2);
  assert.match(cards()[1].text, /^12월 25일 금요일 아침 브리핑/);
});

test("the checks right after it keep their distance and do not repeat the to-do list", async (t) => {
  const { state, until, cards } = mornings(t);
  state.db.saveTask("발표 자료", "2026-12-23");
  // 오늘까지가 아닌 일은 카드에 다 들어가지 않아도 정기 확인이 말하지 않는다.
  for (const due of ["2026-12-30", "2026-12-31", ""])
    state.db.saveTask("나중 일 " + due, due);
  state.answer = () => ({ note: "제안 " + state.asked.length });
  const list = "SELECT 1 FROM messages WHERE text LIKE '오늘까지 확인할%'";
  const listed = () => state.db.all(list).length;
  await until("23T07:55");
  state.asked = [];
  await until("23T09:55");
  assert.deepEqual([cards().length, state.asked.length, listed()], [1, 0, 0]);
  await until("23T10:00");
  assert.equal(state.asked.length, 1);
  state.db.saveTask("새로 생긴 일", "2026-12-23");
  await until("23T13:00");
  assert.equal(listed(), 1);
});

test("the 9 o'clock check tells what the card had no room for", async (t) => {
  const { state, until, cards } = mornings(t);
  for (const n of [1, 2, 3, 4]) state.db.saveTask("일 " + n, "2026-12-23");
  await until("23T08:55");
  assert.match(cards()[0].text, /- 그 밖에 1개$/);
  const said = () =>
    state.db.all("SELECT text FROM messages WHERE room='home'").slice(1);
  assert.deepEqual(said(), []);
  await until("23T09:00");
  assert.match(said()[0].text, /할 일이 4개 있어요[^]*- 일 4/);
});

test("a check due while the model picks mail waits, but a reminder does not", async (t) => {
  const { state, at, cards } = mornings(t);
  planAction(state.db, { action: "morning", value: "9" });
  state.db.saveTask("발표 자료", "2026-12-23");
  const reminder = { action: "later", text: "약", at: korea("23T09:01") };
  planAction(state.db, reminder);
  await at("23T08:55");
  state.mail = [["kim@example.com", "견적서 확인"]];
  state.answer = null;
  const said = () =>
    state.db.all("SELECT text FROM messages WHERE room='home'");
  assert.equal(await at("23T09:00"), 0);
  assert.equal(await at("23T09:01"), 0);
  // 기다리는 동안 메일함을 거듭 열지 않는다.
  assert.equal(state.checks, 1);
  assert.deepEqual(
    said().map((m) => m.text),
    ["다시 확인할 시간이에요. 약"],
  );
  for (let m = 2; m <= 15; m++) await at(korea("23T09:00") + m * minute);
  assert.match(cards()[0].text, /- 발표 자료/);
  assert.equal(said().length, 2);
});

test("a check put off by quiet hours waits its gap after the briefing, but the user's own topic does not", async (t) => {
  const { state, until, cards, quiet } = mornings(t);
  quiet(9.5, 22);
  state.db.saveTask("발표 자료", "2026-12-24");
  state.answer = () => ({ note: "제안 " + state.asked.length });
  const checks = () =>
    state.asked.splice(0).map((a) => (a.at - korea("24T00:00")) / minute / 60);
  await until("23T22:00");
  checks();
  // 9시 30분에 브리핑이 오고, 방해 금지로 밀린 9시 확인은 두 시간 뒤에 온다.
  await until("24T12:00");
  assert.deepEqual([cards().length, checks()], [2, [11.5]]);
  const at = korea("24T12:30");
  planAction(state.db, { action: "later", text: "계약서", at });
  await until("24T12:30");
  assert.deepEqual(checks(), [12.5]);
});

test("it is the day's only word at the lowest step, and comes even when that is spent", async (t) => {
  const { state, until, cards } = mornings(t);
  planAction(state.db, { action: "frequency", value: "less" });
  state.entries = [event("팀 회의", "23T10:00")];
  state.answer = () => ({ note: "제안" });
  countTalk(state.db, korea("23T01:00"));
  await until("23T23:55");
  assert.deepEqual([cards().length, state.asked.length], [1, 0]);
});

test("important mail is still checked after the briefing, even at the lowest step", async (t) => {
  for (const morning of ["looked", "failed", "silent", "full"]) {
    const { state, at, until, cards } = mornings(t);
    const looked = morning === "looked";
    planAction(state.db, { action: "frequency", value: "less" });
    state.entries = [event("팀 회의", "23T10:00")];
    state.mail = [["bank@example.com", "카드 확인"]];
    const answer = ({ reason }: { reason: string }) => {
      // 답할 메일이 아니라고 한 것이 중요하지 않다는 뜻은 아니다.
      if (reason === "morning") return looked ? {} : "오류";
      return { note: "카드사 메일을 확인해 주세요.", importantMail: 1 };
    };
    state.answer = morning === "failed" || looked ? answer : null;
    if (morning === "full")
      for (let n = 0; n < 24; n++) state.db.enqueue("home", "idle", "{}");
    await at("23T08:00");
    state.db.write("DELETE FROM jobs WHERE kind='idle'");
    await until("23T08:10");
    assert.equal(cards().length, 1);
    assert.doesNotMatch(cards()[0].text, /답할 메일/);
    state.answer = answer;
    await until("23T21:30");
    const again = [{ at: korea("23T08:15"), reason: "mail" }];
    const asked = state.asked.filter(({ reason }) => reason !== "morning");
    assert.deepEqual(asked, again, morning);
    assert.ok(phoneSignals(state.db, true)[0][1]);
    t.mock.timers.reset();
  }
});

test("a check that starts while the calendar is read waits for it", async (t) => {
  const { state, review, cards } = mornings(t);
  state.mail = [["kim@example.com", "견적서 확인"]];
  let arrive = (_: CalendarEntry[]) => {};
  const slow = new Promise<CalendarEntry[]>((resolve) => (arrive = resolve));
  t.mock.timers.setTime(korea("23T08:00"));
  const mailbox = {
    version: 0,
    status: () => ({ connected: false }) as any,
    check: async () => [],
  };
  const first = reviewWithMail(state.db, mailbox, Date.now(), async () => ({
    entries: await slow,
  }));
  wake(state.db, korea("23T07:00"));
  t.mock.timers.setTime(korea("23T08:01"));
  assert.equal(await review(), false);
  assert.equal(state.reads, 0);
  arrive([event("팀 회의", "23T10:00")]);
  await first;
  assert.equal(cards().length, 1);
});

const letter = (id: string, at: string, title = id): Unanswered => ({
  id,
  to: "kim@example.com",
  title,
  excerpt: "확인 부탁드립니다.",
  at: korea(at),
});
const heading = "답을 기다리는 메일 (받은 편지함에서 아직 답을 못 봤어요)";

test("a sent mail without an answer is named once, three weekdays later", async (t) => {
  const { state, at, cards, reopen } = mornings(t);
  state.sent = [
    letter("a", "18T15:00", "견적서\n문의"),
    letter("b", "18T16:00", "감사합니다"),
    letter("c", "11T23:00", "오래된 문의"),
    letter("d", "21T10:00", ""),
  ];
  state.answer = ({ waiting }) => ({
    waitingMails: waiting.flatMap((mail: Unanswered, n: number) =>
      mail.title === "감사합니다" ? [] : [n + 1, 9],
    ),
  });
  assert.equal(await at("22T08:00"), 0);
  assert.equal(state.asked.length, 0);
  assert.equal(await at("23T08:00"), 1);
  const line = "- 견적서 문의 · kim@example.com · 12월 18일에 보냄";
  assert.equal(
    cards()[0].text,
    `12월 23일 수요일 아침 브리핑\n\n${heading}\n${line}`,
  );
  // 새 메일이 없어도 아침의 한 번으로 묻고, 다른 확인은 부르지 않는다.
  assert.deepEqual(state.asked, [{ at: korea("23T08:00"), reason: "morning" }]);
  reopen();
  assert.equal(await at("24T08:00"), 2);
  assert.doesNotMatch(cards()[1].text, /견적서/);
  assert.match(cards()[1].text, /- 제목 없음 · kim@example.com · 12월 21일/);
  // 답이 필요 없다고 고른 메일도 다시 묻지 않는다.
  assert.deepEqual(
    state.input.waiting.map((mail: Unanswered) => mail.title),
    [""],
  );
  // 다른 때의 확인은 보낸 편지함을 열지 않는다.
  const checks = state.asks.length;
  await at("24T13:00");
  assert.deepEqual(state.asks.slice(checks), [undefined]);
  assert.equal(await at("25T08:00"), 2);
  assert.equal(state.asked.length, 2);
});

test("the wait is counted in the account's weekdays and ends after ten days", (t) => {
  const { state } = mornings(t);
  for (const [now, until] of [
    ["24", "22"], // 목요일에는 월요일에 보낸 것까지
    ["25", "23"],
    ["26", "23"], // 토요일과 일요일은 세지 않는다.
    ["27", "23"],
    ["28", "24"],
    ["29", "25"],
    ["30", "28"],
  ]) {
    const ask = sentAsk(state.db, korea(now + "T08:00"))!;
    assert.equal(ask.until, korea(until + "T00:00"), now);
    assert.equal(ask.since, korea(Number(now) - 10 + "T00:00"));
  }
  storeSetting(state.db, "timezone", "America/New_York");
  const ask = sentAsk(state.db, korea("25T08:00"))!;
  assert.equal(ask.until, korea("22T14:00"));
});

test("only the mails named in the card are done, the rest come the next day", async (t) => {
  const { state, at, cards } = mornings(t);
  state.sent = ["a", "b", "c", "d"].map((id) => letter(id, "18T15:00"));
  const asked = () => state.input.waiting.map((mail: Unanswered) => mail.title);
  // 모델이 실패하거나 옛 작업자가 고르지 않으면 알린 것으로 세지 않는다.
  state.entries = [event("팀 회의", "23T10:00")];
  state.answer = () => "모델 오류";
  await at("23T08:00");
  state.answer = () => ({ replyMails: [] });
  await at("24T08:00");
  assert.equal(cards().length, 2);
  for (const { text } of cards()) assert.doesNotMatch(text, /기다리는/);
  state.answer = () => ({ waitingMails: [4, 3, 2, 1] });
  await at("25T08:00");
  assert.deepEqual(asked(), ["a", "b", "c", "d"]);
  assert.match(cards()[2].text, /- d · .*\n- c · .*\n- b · .*\n- 그 밖에 1개$/);
  state.answer = () => ({ waitingMails: [1] });
  await at("26T08:00");
  assert.deepEqual(asked(), ["a"]);
  assert.match(cards()[3].text, /- a · /);
  // 모델이 고르기 전에 브리핑을 끄면 넘기지 않고, 알리지 못했으므로 다음에 다시 묻는다.
  state.sent = [letter("e", "22T15:00")];
  state.answer = null;
  await at("27T08:00");
  planAction(state.db, { action: "morning", value: "off" });
  state.answer = () => ({ waitingMails: [1] });
  await at("27T08:05");
  assert.deepEqual([asked(), cards().length], [["a"], 4]);
  planAction(state.db, { action: "morning", value: "8" });
  assert.equal(await at("28T08:00"), 5);
  assert.match(cards()[4].text, /- e · /);
});

test("reading sent mail is told on a card the day before it starts, once", async (t) => {
  const { state, at, cards } = mornings(t);
  const told = () =>
    dashboard(state.db).feed.filter((f) => f.kind === "notice");
  storeSetting(state.db, "sentRead", "");
  state.sent = [letter("a", "18T15:00")];
  state.answer = () => ({ waitingMails: [1] });
  planAction(state.db, { action: "morning", value: "off" });
  await at("22T09:00");
  assert.deepEqual(told(), []);
  planAction(state.db, { action: "morning", value: "8" });
  const left = talksLeft(state.db, korea("23T08:00"));
  await at("23T08:00");
  assert.match(
    told()[0].text,
    /보낸 메일도.*제목, 글 일부.*저장.*2주 동안 저장/,
  );
  assert.deepEqual([state.asks.at(-1), cards().length], [undefined, 0]);
  assert.equal(talksLeft(state.db, Date.now()), left);
  assert.equal(sentAsk(state.db, Date.now()), undefined);
  planAction(state.db, { action: "hide", id: told()[0].id });
  await at("24T08:00");
  assert.equal(state.asks.at(-1)?.after, korea("23T00:00"));
  assert.deepEqual([told().length, cards().length], [0, 1]);
});

test("sent mail is read in the same borrowed connection and leaves only its number", async (t) => {
  const { state } = mornings(t);
  const dir = fs.mkdtempSync("/tmp/sent-mail-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const password = "notARealSecret";
  const asks: (SentAsk | undefined)[] = [];
  const connect = async (keep?: string) => {
    const lent: string[] = [];
    const mailbox: Mailbox = new Mailbox(
      state.db,
      dir,
      "member",
      "fake",
      async (_, _c, _q, ask) => {
        asks.push(ask);
        const received = { sender: "lee@example.com", title: "소식" };
        const mails = [
          letter("a", "18T15:00", "견적 문의"),
          letter("b", "18T15:00", "계좌 이체 확인"),
        ].filter(({ id }) => ask && !ask.done.includes(id));
        return [{ ...received, excerpt: "" }, ...mails];
      },
      (request) => {
        lent.push(request);
        mailbox.lend({ request, password });
      },
    );
    const mail = "example@naver.com";
    await mailbox.check({ action: "attachMail", mail, password, keep });
    t.mock.timers.setTime(Date.now() + 5000);
    return { mailbox, lent };
  };
  t.mock.timers.setTime(korea("23T08:00"));
  for (const keep of ["phone", undefined]) {
    const { mailbox, lent } = await connect(keep);
    await reviewWithMail(state.db, mailbox, Date.now(), async () => ({ entries: [] }));
    // 다시 연결해도 이미 알린 메일과 거른 메일은 다시 묻지 않는다.
    assert.deepEqual(asks.at(-1)!.done.sort(), keep ? [] : ["a", "b"]);
    assert.equal(lent.length, keep ? 1 : 0);
    assert.equal(asks.length, keep ? 2 : 4);
    // 보낸 메일은 새 소식이 아니다.
    const inputs = state.db.all("SELECT label FROM inputs");
    assert.equal(inputs.map((row) => row.label).join(), "lee@example.com");
    const job = state.db.claim("server")!;
    const { waiting } = JSON.parse(job.request);
    assert.equal(waiting.length, keep ? 1 : 0);
    assert.doesNotMatch(job.request, /이체/);
    const answer = { note: "", later: "", minutes: 0, waitingMails: [1] };
    state.db.finish(job.id, job.lease, JSON.stringify(answer));
    mailbox.disconnect();
    t.mock.timers.setTime(korea("24T08:00"));
  }
  state.db.write("DELETE FROM briefings");
  state.db.write("DELETE FROM messages");
  const { tables } = state.db.one(
    "SELECT json_group_array(name) tables FROM sqlite_master WHERE type='table'",
  );
  const kept = JSON.parse(tables).map((x: string) =>
    state.db.all(`SELECT * FROM "${x}"`),
  );
  assert.doesNotMatch(JSON.stringify(kept), /견적|이체|kim@example/);
  assert.ok(setting(state.db, "sentDone/a"));
  pruneTransient(state.db, korea("23T08:00") + 31 * 1440 * minute);
  assert.equal(setting(state.db, "sentDone/a"), "");
});

test("turning suggestions off while the calendar is read stops the briefing", async (t) => {
  const { state } = mornings(t);
  t.mock.timers.setTime(korea("23T08:00"));
  const mailbox = {
    version: 0,
    status: () => ({ connected: true, busy: false }) as any,
    check: async () => {
      remember(state.db, "견적서", "mail", "k@e.com", "x");
      return [];
    },
  };
  const off = { action: "preferences", enabled: false, text: "" };
  await reviewWithMail(state.db, mailbox, Date.now(), async () => {
    planAction(state.db, off);
    return { entries: [event("팀 회의", "23T10:00")] };
  });
  assert.deepEqual(state.db.all("SELECT * FROM jobs"), []);
  assert.deepEqual(dashboard(state.db).feed, []);
});

test("disconnecting the mail while the calendar is read drops the sent mail just read", async (t) => {
  const { state, cards } = mornings(t);
  t.mock.timers.setTime(korea("23T08:00"));
  const dir = fs.mkdtempSync("/tmp/sent-mail-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mailbox = new Mailbox(
    ...([state.db, dir, "member", "fake"] as const),
    async (_, _c, _q, ask) =>
      ask ? [letter("a", "18T15:00", "견적 문의")] : [],
  );
  const mail = "example@naver.com";
  const attach = () =>
    mailbox.check({ action: "attachMail", mail, password: "notARealSecret" });
  await attach();
  t.mock.timers.setTime(korea("23T08:01"));
  await reviewWithMail(state.db, mailbox, Date.now(), async () => {
    mailbox.disconnect();
    // 그사이 다시 연결해도 앞서 읽은 것은 쓰지 않는다.
    t.mock.timers.setTime(korea("23T08:02"));
    await attach();
    return { entries: [event("팀 회의", "23T10:00")] };
  });
  assert.deepEqual(state.db.all("SELECT * FROM jobs"), []);
  assert.match(cards()[0].text, /브리핑\n\n오늘 일정\n- 오전 10:00 팀 회의$/);
});

test("a request no worker takes is gone once it cannot be sent, and is never handed over", async (t) => {
  const { state, at, reopen, review } = mornings(t);
  const jobs = () => state.db.all("SELECT request FROM jobs");
  const choose = (value: string) =>
    planAction(state.db, { action: "morning", value });
  state.sent = [letter("a", "17T15:00", "견적 문의")];
  state.answer = null;
  for (const [day, stop] of [
    // 브리핑을 끄면 바로 지운다. 아직 보낼 수 있는 시각으로 옮기면 그대로 둔다.
    ["22", () => (choose("7"), assert.equal(jobs().length, 1), choose("off"))],
    // 서버가 꺼져 있던 사이에 때가 지났으면, 다시 켠 뒤 먼저 온 작업자에게도 주지 않는다.
    ["23", () => (reopen(), t.mock.timers.setTime(korea("23T13:00")))],
    ["24", () => t.mock.timers.setTime(korea("24T08:10"))],
  ] as const) {
    choose("8");
    await at(`${day}T08:00`);
    assert.match(JSON.stringify(jobs()), /견적 문의/);
    stop();
    if (day !== "22") assert.equal(state.db.claim("server"), null);
    assert.deepEqual(jobs(), []);
  }
  // 다음 날 브리핑이 시작돼도 전날 작업은 되살아나지 않는다.
  await at("25T08:00");
  reopen();
  state.entries = [event("팀 회의", "28T10:00")];
  state.sent = [letter("b", "23T15:00", "새 문의")];
  t.mock.timers.setTime(korea("28T08:00"));
  await review();
  assert.equal(jobs().length, 2);
  assert.match(state.db.claim("server")!.request, /새 문의/);
  assert.equal(jobs().length, 1);
});

test("the time spent reading counts: what ended meanwhile is left out, and noon stops it", async (t) => {
  const { state, cards } = mornings(t);
  const entries = [
    event("방금 끝난 일", "23T09:00", false, "23T10:02"),
    event("팀 회의", "23T11:00"),
  ];
  const read = (time: string) => {
    t.mock.timers.setTime(korea(time));
    const began = Date.now();
    // 부르기 전에 본체를, 부른 뒤에 메일과 달력을 읽는 데 1분씩 걸린다.
    const wait = (minutes: number) =>
      t.mock.timers.setTime(Date.now() + minutes * minute);
    const mailbox = {
      version: 0,
      status: () => ({ connected: true, busy: false }) as any,
      check: async () => (wait(1), []),
    };
    wait(1);
    return reviewWithMail(state.db, mailbox, began, async () => {
      wait(1);
      return { entries };
    });
  };
  await read("23T11:58");
  assert.deepEqual(cards(), []);
  await read("23T10:00");
  assert.equal(cards()[0].at, korea("23T10:03"));
  assert.match(cards()[0].text, /오늘 일정\n- 오전 11:00 팀 회의$/);
});

test("a suggestion rings the phone once told, and stops when it is hidden or a day passes", (t) => {
  const { state } = mornings(t);
  const id = "11111111-2222-4333-8444-555555555555";
  addNote(
    state.db,
    id,
    "렌터카를 비교해 드릴까요?",
    korea("23T10:00"),
    "suggestion",
  );
  const signal = (time: string) =>
    phoneSignals(state.db, false, new Date(korea(time))).find(
      ([kind]) => kind === "suggestion:",
    )?.[1];
  assert.equal(signal("23T10:01"), id);
  assert.equal(signal("24T10:01"), null);
  settleQuiet(state.db, {
    quiet: { start: 0, end: 720, timezone: "Asia/Seoul" },
    timezone: "Asia/Seoul",
  });
  assert.equal(signal("23T10:01"), undefined);
  settleQuiet(state.db, { quiet: null, timezone: "Asia/Seoul" });
  planAction(state.db, { action: "hide", id });
  assert.equal(signal("23T10:01"), null);
});

test("the phone hears only an id, until the card is hidden or the day ends", async (t) => {
  const { state, at, cards } = mornings(t);
  state.entries = [event("팀 회의", "23T10:00")];
  const signal = (time: string) =>
    phoneSignals(state.db, false, new Date(korea(time))).at(-1)![1];
  assert.equal(signal("23T08:00"), null);
  await at("23T08:00");
  const { id } = cards()[0];
  assert.match(id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(signal("23T23:59"), id);
  assert.equal(signal("24T00:00"), null);
  planAction(state.db, { action: "hide", id });
  assert.equal(signal("23T09:00"), null);
});

test("the core's calendar is asked with fixed code, an id and two times, and a failure tells nothing", async (t) => {
  const dir = fs.mkdtempSync("/tmp/calendar-");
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
    readCalendar(dir + "/personal", process.cwd(), account)(1000, 2000);
  const entries = [event("팀 회의", "23T10:00")];
  reply(JSON.stringify(entries));
  // 본체가 없는 컴퓨터에서는 부르지 않는다.
  assert.deepEqual(await read(), []);
  fs.writeFileSync(dir + "/rakazo-core/compose.yaml", "");
  assert.deepEqual(await read("$(whoami)"), []);
  assert.throws(() => fs.readFileSync(dir + "/asked"));
  assert.equal(warned.mock.callCount(), 0);
  assert.deepEqual(await read(), entries);
  const asked = fs.readFileSync(dir + "/asked", "utf8");
  const script = fs.readFileSync("ops/today-calendar.mjs", "utf8");
  assert.ok(asked.startsWith("compose\nexec\n-T\napi\nnode\n"));
  assert.ok(asked.endsWith(script + `\n${me}\n1000\n2000\n`));
  for (const [output, status] of [
    [JSON.stringify(entries), 1],
    ['[{"title":"팀 회의"}]', 0],
    ['[{"title":"팀 회의","at":1,"allDay":false}]', 0],
    ["팀 회의", 0],
  ] as const) {
    reply(output, status);
    assert.deepEqual(await read(), []);
  }
  const logged = warned.mock.calls.flatMap((call) => call.arguments);
  assert.deepEqual(logged, Array(4).fill("private calendar unavailable"));
});

test("비서 알림과 관심사는 하나씩 바꿔도 다른 하나를 덮지 않는다", () => {
  const db = new Store(":memory:");
  const change = (part: object) =>
    planAction(db, { action: "preferences", ...part });
  const now = () => {
    const { enabled, interests } = dashboard(db);
    return { enabled, interests };
  };
  const searches = () => db.all("SELECT 1 FROM jobs WHERE kind='news'").length;
  change({ enabled: false });
  // 꺼 둔 채 직접 시작한 소식 검색은 관심사를 저장해도 이어지고, 다시 끄면 멈춘다.
  db.enqueue("home", "news", "로봇");
  change({ text: " 운동 " });
  assert.deepEqual(now(), { enabled: false, interests: "운동" });
  assert.equal(searches(), 1);
  change({ enabled: false });
  assert.equal(searches(), 0);
  change({ enabled: true });
  assert.deepEqual(now(), { enabled: true, interests: "운동" });
  assert.throws(() => change({}), /다시 선택/);
  assert.throws(() => change({ enabled: "off" }), /다시 선택/);
  db.db.close();
});
