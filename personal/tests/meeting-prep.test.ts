import assert from "node:assert/strict";
import * as fs from "node:fs";
import test, { type TestContext } from "node:test";
import type { Upcoming } from "../src/activity";
import { remember } from "../src/continuity";
import { countTalk, talksLeft } from "../src/frequency";
import { prepareMeetings, relation } from "../src/meeting-prep";
import { phoneSignals, settleQuiet } from "../src/notices";
import { dashboard, planAction } from "../src/planner";
import { Store } from "../src/store";

const minute = 60_000;
const korea = (time: string) => Date.parse(`2026-12-${time}:00+09:00`);

/** 가상 시계로 도는 하루. 본체 달력과 메일함 자리에는 정해 둔 것이 있다. */
function meetings(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: korea("24T07:00") });
  const dir = fs.mkdtempSync("/tmp/meetings-");
  const open = () => new Store(dir + "/personal.sqlite");
  const state = {
    db: open(),
    events: [] as {
      id: string;
      at: string;
      values: object | null;
      titleField?: string;
    }[],
    /** 메일 서버에 있는, 아직 읽지 않은 메일. */
    arrived: [] as [sender: string, title: string, text: string][],
    connected: true,
    busy: false,
    last: 0,
    checks: [] as number[],
    whileReading: () => {},
  };
  t.after(() => {
    state.db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const mailbox = {
    status: () => state as any,
    check: async () => {
      state.checks.push(Date.now());
      state.last = Date.now();
      for (const letter of state.arrived.splice(0)) mail(...letter);
      state.whileReading();
      return [];
    },
  };
  const mail = (sender: string, title: string, text: string) =>
    remember(state.db, title, "mail", sender, title + "\n" + text);
  const notes = (title: string, at: string, text: string, kind = "meet") => {
    const id = state.db.create(title, kind, "ready");
    state.db.write("UPDATE rooms SET created=? WHERE id=?", korea(at), id);
    const summary = "## 핵심 요약\n" + text;
    state.db.add(id, "notes", summary + "\n\n## 할 일\n- 확인된 할 일 없음");
  };
  const event = (at: string, title: string, more = {}, id = title) => {
    const row = { id, at, values: { title, status: "planned", ...more } };
    state.events.push(row);
    return row;
  };
  const cards = () =>
    dashboard(state.db)
      .feed.filter((f) => f.kind === "meeting")
      .reverse();
  /** 그 시각에 본체를 읽고, 지금까지 온 카드의 수를 준다. */
  const at = async (time: string | number) => {
    t.mock.timers.setTime(typeof time === "string" ? korea(time) : time);
    const upcoming: Upcoming[] = state.events.map(({ at, values, ...row }) => ({
      ...{ at: korea(at), titleField: "title", ...row },
      values: values && JSON.stringify(values),
    }));
    await prepareMeetings(state.db, mailbox, upcoming);
    return cards().length;
  };
  /** 그때까지 1분마다 읽는다. */
  const until = async (time: string) => {
    while (Date.now() < korea(time)) await at(Date.now() + minute);
    return cards().length;
  };
  const reopen = () => {
    state.db.db.close();
    state.db = open();
  };
  return { state, mail, notes, event, cards, at, until, reopen };
}
const quietUntil = (end: number) => ({
  quiet: { start: 0, end: end * 60, timezone: "Asia/Seoul" },
  timezone: "Asia/Seoul",
});

test("half an hour before a meeting, one card tells the mail and notes it rests on", async (t) => {
  const { state, mail, notes, event, cards, until, reopen } = meetings(t);
  t.mock.timers.setTime(korea("23T17:00"));
  mail("kim@example.com", "알파 견적서 확인", "내일 봐 주세요.");
  mail("ad@example.com", "(광고) 알파 견적 할인", "지금 구매하세요.");
  mail("lee@example.com", "점심 메뉴", "골라 주세요.");
  notes("알파 킥오프", "16T14:00", "견적을 두 가지로\n받기로 했다.");
  notes("알파 견적 예시", "15T14:00", "예시 회의다.", "sample");
  notes("알파 납품", "18T14:00", "견적에 납품일을 넣기로 했다.", "upload");
  notes("워크숍", "20T14:00", "장소를 정했다.");
  event("24T10:00", "알파\n견적 회의");
  t.mock.timers.setTime(korea("24T09:00"));
  const left = talksLeft(state.db, Date.now());
  assert.equal(await until("24T09:29"), 0);
  assert.equal(await until("24T09:30"), 1);
  assert.equal(
    cards()[0].text,
    `오전 10:00 알파 견적 회의 준비물

관련 메일
- 알파 견적서 확인 · kim@example.com · 12월 23일 확인

지난 회의록
- 12월 18일 알파 납품 · 견적에 납품일을 넣기로 했다.
- 12월 16일 알파 킥오프 · 견적을 두 가지로 받기로 했다.`,
  );
  assert.equal(cards()[0].at, korea("24T09:30"));
  assert.equal(talksLeft(state.db, Date.now()), left - 1);
  const said = state.db.all("SELECT text FROM messages WHERE room='home'");
  assert.deepEqual(
    said.map((m) => m.text),
    cards().map((c) => c.text),
  );
  reopen();
  assert.equal(await until("24T09:45"), 1);
  planAction(state.db, { action: "hide", id: cards()[0].id });
  assert.equal(await until("24T10:30"), 0);
  assert.deepEqual(state.db.all("SELECT * FROM jobs"), []);
});

test("nothing related, no name or unreadable text tells nothing", async (t) => {
  const { state, mail, event, until } = meetings(t);
  mail("kim@example.com", "알파 견적서 확인", "점심 회의 때 봐요.");
  // 메일과 회의록이 아닌 글은 근거가 아니다.
  remember(state.db, "phone", "notification", "폰", "베타 계약\n내일");
  const room = state.db.create("베타 계약", "meet", "ready");
  state.db.add(room, "assistant", "베타 계약은 내일이에요.");
  event("24T10:00", "베타 계약");
  event("24T10:00", "점심 회의");
  event("24T10:00", " ", { notes: "알파 견적서" });
  state.events.push({ id: "sealed", at: "24T10:00", values: null });
  assert.equal(await until("24T10:30"), 0);
});

test("a moved meeting is told at its new time, and a cancelled or finished one never", async (t) => {
  const { mail, event, at, until, cards } = meetings(t);
  mail("kim@example.com", "확인 부탁드려요", "알파 견적서예요.");
  const moved = event("24T10:00", "알파 견적 회의");
  event("24T10:10", "알파 견적 취소", { status: "cancelled" });
  event("24T10:10", "알파 견적 끝냄", { status: "done" });
  await until("24T09:29");
  moved.at = "24T10:30";
  assert.equal(await until("24T09:59"), 0);
  assert.equal(await until("24T10:00"), 1);
  assert.match(cards()[0].text, /^오전 10:30 알파 견적 회의 준비물/);
  // 알린 뒤에 옮기면 새 시각에 한 번 더 알리고, 되돌리면 다시 알리지 않는다.
  moved.at = "24T15:00";
  assert.equal(await until("24T14:30"), 2);
  moved.at = "24T10:30";
  assert.equal(await at("24T10:05"), 2);
});

test("a meeting learnt of late is told until it starts", async (t) => {
  const { mail, event, at } = meetings(t);
  mail("kim@example.com", "알파 견적서 확인", "본문");
  event("24T10:00", "알파 견적 회의");
  assert.equal(await at("24T10:00"), 0);
  assert.equal(await at("24T09:59"), 1);
});

test("quiet hours hold it, and it still comes if they end before the start", async (t) => {
  const { state, mail, event, until, cards } = meetings(t);
  mail("kim@example.com", "알파 견적서 확인", "본문");
  event("24T09:30", "알파 견적 회의");
  event("24T10:20", "알파 견적 정리");
  settleQuiet(state.db, quietUntil(10));
  assert.equal(await until("24T09:59"), 0);
  assert.deepEqual(state.checks, []);
  await until("24T10:30");
  assert.deepEqual(
    cards().map((c) => c.at),
    [korea("24T10:00")],
  );
});

test("suggestions turned off, also while mail is read, tell nothing", async (t) => {
  const { state, mail, event, at } = meetings(t);
  mail("kim@example.com", "알파 견적서 확인", "본문");
  event("24T10:00", "알파 견적 회의");
  const enabled = (enabled: boolean) =>
    planAction(state.db, { action: "preferences", enabled, text: "" });
  state.whileReading = () => enabled(false);
  assert.equal(await at("24T09:30"), 0);
  assert.equal(state.checks.length, 1);
  assert.equal(await at("24T09:31"), 0);
  enabled(true);
  assert.equal(await at("24T09:32"), 1);
});

test("the day's cards stop at the chosen number, yet come after other talk used it up", async (t) => {
  const { state, mail, event, until, cards } = meetings(t);
  mail("kim@example.com", "알파 견적서 확인", "본문");
  for (const at of ["10:00", "10:00", "10:05", "10:30"])
    event("24T" + at, "알파 견적", {}, at + state.events.length);
  for (const id of ["a", "b", "c"]) {
    countTalk(state.db, Date.now());
    const other = "INSERT INTO briefings(id,text,at,kind) VALUES(?,'',?,'')";
    state.db.write(other, id, Date.now());
  }
  assert.equal(talksLeft(state.db, Date.now()), 0);
  assert.equal(await until("24T09:30"), 2);
  assert.equal(await until("24T11:00"), 3);
  assert.match(cards()[2].text, /^오전 10:05/);
  planAction(state.db, { action: "frequency", value: "less" });
  event("25T10:00", "알파 견적", {}, "a");
  event("25T10:10", "알파 견적", {}, "b");
  assert.equal(await until("25T10:10"), 4);
});

test("mail is read once as a meeting comes near, and what arrives later still counts", async (t) => {
  const { state, event, at, until, cards } = meetings(t);
  event("24T10:00", "알파 견적 회의");
  event("24T10:20", "베타 계약");
  state.last = korea("24T09:00");
  state.busy = true;
  await until("24T09:30");
  assert.deepEqual(state.checks, []);
  state.busy = false;
  await until("24T09:49");
  assert.deepEqual(state.checks, [korea("24T09:31")]);
  state.arrived = [["choi@example.com", "베타 계약서", "3조를 봐 주세요."]];
  await until("24T09:59");
  assert.deepEqual(state.checks.slice(1), [korea("24T09:50")]);
  assert.match(cards()[0].text, /^오전 10:20 베타 계약 준비물/);
  // 메일을 읽지 못해도 1분마다 되풀이하지 않는다.
  event("24T11:00", "감마");
  state.whileReading = () => {
    state.last = 0;
    throw new Error("offline");
  };
  await until("24T10:40");
  assert.deepEqual(state.checks.slice(2), [korea("24T10:30")]);
  // 다가온 뒤에 다른 확인이 읽었으면 또 읽지 않는다.
  event("24T11:30", "엡실론");
  state.last = korea("24T11:05");
  await at("24T11:06");
  state.connected = false;
  event("24T12:00", "델타");
  await at("24T11:40");
  assert.equal(state.checks.length, 3);
});

test("rare words, an address or the same name relate; common words do not", () => {
  const letter = (name: string, text = "") => ({
    ...{ name, text, label: "Kim@example.com" },
  });
  const minutes = (name: string, text = "") => ({ name, text });
  const relates = (title: string, source: object, memo = "") =>
    relation({ title, memo }, source as any) > 0;
  for (const [title, source, memo] of [
    ["알파 견적 회의", letter("납품 일정", "알파는 견적서에 넣었어요")],
    ["치과", letter("[서울치과] 진료 안내")],
    ["김민수와 점심", letter("김민수입니다")],
    ["1:1", letter("안녕하세요"), "참석: kim@example.com, 나"],
    ["회의", minutes("계약서 초안", "베타 물류"), "베타 물류 건"],
    ["백엔드 회의", minutes("채용", "백엔드 지원자 이도윤"), "이도윤 님"],
    ["주간 회의", minutes("주간 회의 12/17")],
    ["알파 견적".normalize("NFD"), letter("알파 견적서")],
    ["Alpha QA", minutes("alpha", "The qa plan")],
  ] as const)
    assert.ok(relates(title, source, memo), title);
  for (const [title, source, memo] of [
    ["점심 회의", letter("점심 회의 안내", "회의 뒤 점심")],
    ["점심 회의", letter("점심 회의")],
    ["회의", minutes("회의")],
    ["Google Meet 회의", minutes("Google Meet 회의", "비용")],
    ["디자인 리뷰", letter("디자인 뉴스레터")],
    ["치과", letter("진료 안내", "서울치과입니다")],
    ["24일 3층 회의", letter("24일 3층 공사")],
    ["A B 회의", letter("A B 검사")],
    ["알파 QA", letter("납품 일정", "알파 건이에요"), "알파 건"],
    ["디자인 회의", minutes("예산", "로고 시안"), "로고 시안"],
    ["1:1", letter("안녕하세요"), "minkim@example.com"],
    ["app", letter("application form")],
  ] as const)
    assert.ok(!relates(title, source, memo), title);
});

test("the title comes from the field the calendar shows, and the closest three are named", async (t) => {
  const { state, mail, cards, at } = meetings(t);
  for (const n of [1, 2, 3, 4]) mail("a@example.com", "알파 견적 " + n, "본문");
  mail("a@example.com", "알파 견적 납품", "본문");
  const values = { title: "베타", f1: "알파 견적 납품" };
  state.events.push({ id: "x", at: "24T10:00", values, titleField: "f1" });
  await at("24T09:40");
  const [head, listed] = cards()[0].text.split("\n\n");
  assert.equal(head, "오전 10:00 알파 견적 납품 준비물");
  assert.match(listed, /^관련 메일\n- 알파 견적 납품 · /);
  assert.match(listed, /\n- 그 밖에 2개$/);
});

test("the phone hears only an id, until the meeting starts or the card is hidden", async (t) => {
  const { state, mail, event, cards, at } = meetings(t);
  mail("kim@example.com", "알파 견적서 확인", "본문");
  event("24T10:00", "알파 견적 회의");
  const signal = (time: string) =>
    phoneSignals(state.db, false, new Date(korea(time))).find(
      ([kind]) => kind === "meeting:",
    )![1];
  assert.equal(signal("24T09:30"), null);
  await at("24T09:30");
  const { id } = cards()[0];
  assert.match(id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(signal("24T09:59"), id);
  assert.equal(signal("24T10:00"), null);
  planAction(state.db, { action: "hide", id });
  assert.equal(signal("24T09:40"), null);
});
