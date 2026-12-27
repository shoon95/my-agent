import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { forgetPayments } from "../src/payments";
import { addNote, dashboard, planAction } from "../src/planner";
import { mornings } from "./morning.test";

const title = "생일 (폰 연락처에 적힌 날짜예요)";
/** "가나 12-28, 다라 01-01"처럼 적은 생일. */
const people = (text: string) =>
  text.split(", ").map((person) => {
    const [name, day] = person.split(" ");
    return { name, day };
  });

function birthdays(t: TestContext) {
  const home = mornings(t);
  const { state, at, cards } = home;
  let turns = 0;
  /** id가 없으면 새 번호로 켠다. */
  const send = (people: unknown, id?: unknown) => {
    const how = id === undefined ? { id: `on-${++turns}`, on: true } : { id };
    planAction(state.db, { action: "birthdays", people, ...how });
  };
  const known = () => dashboard(state.db).birthdays;
  const names = () =>
    state.db.all("SELECT name FROM birthdays ORDER BY name").map((x) => x.name);
  /** 그날 아침 브리핑에 적힌 생일. */
  const told = async (day: string) => {
    const before = cards().length;
    const date = day.length > 5 ? day : "2026-" + day;
    await at(Date.parse(date + "T08:00:00+09:00"));
    const [card] = cards().slice(before);
    const parts: string[] = (card?.text ?? "").split("\n\n");
    const part = parts.find((part) => part.split("\n")[0] === title);
    return part?.split("\n").slice(1) ?? [];
  };
  return { ...home, send, known, names, told };
}

test("a birthday is told once within three days before and once on the day", async (t) => {
  const { state, send, known, told, reopen, at } = birthdays(t);
  assert.equal(known(), null);
  const list = people("가나 12-28, 다라 01-01");
  send(list);
  assert.equal(known()?.count, 2);
  assert.deepEqual(await told("12-24"), []);
  assert.deepEqual(await told("12-25"), ["- 곧: 가나 (12월 28일)"]);
  // 서버를 다시 켜거나 폰이 목록을 다시 보내도 또 말하지 않는다.
  reopen();
  await at("25T08:05");
  send(list, known()?.id);
  state.db.saveTask("발표 자료", "");
  assert.deepEqual(await told("12-26"), []);
  // 껐다가 다시 켜도 앞두고 알린 때는 잊지 않는다.
  send(null);
  send(people("가나 12-28, 다라 01-01, 마바 12-29"));
  assert.deepEqual(await told("12-27"), ["- 곧: 마바 (12월 29일)"]);
  send(list);
  assert.deepEqual(await told("12-28"), ["- 오늘: 가나"]);
  // 29일에 서버가 꺼져 있었으면 다음 아침에 말한다.
  assert.deepEqual(await told("12-30"), ["- 곧: 다라 (1월 1일)"]);
  assert.deepEqual(await told("12-31"), []);
  assert.deepEqual(await told("2027-01-01"), ["- 오늘: 다라"]);
  assert.deepEqual(await told("2027-12-25"), ["- 곧: 가나 (12월 28일)"]);
});

test("a line names three people and counts the rest, who are named the next day", async (t) => {
  const { send, known, told } = birthdays(t);
  const list = "마 12-28, 라 12-28, 다 12-28, 나 12-28, 하 12-27, 오늘이 12-25";
  send(people(list));
  const soon = "하 (12월 27일), 나 (12월 28일), 다 (12월 28일)";
  assert.deepEqual(await told("12-25"), [
    "- 오늘: 오늘이",
    `- 곧: ${soon}, 그 밖에 2명`,
  ]);
  // 켜 둔 채 새로 적은 사람도 함께 적는다.
  send(people(list + ", 바 12-28"), known()?.id);
  assert.deepEqual(await told("12-26"), [
    "- 곧: 라 (12월 28일), 마 (12월 28일), 바 (12월 28일)",
  ]);
  assert.deepEqual(await told("12-28"), ["- 오늘: 나, 다, 라, 그 밖에 2명"]);
});

test("a birthday on February 29 is on the 28th in other years", async (t) => {
  const { send, told } = birthdays(t);
  send(people("윤달 02-29"));
  assert.deepEqual(await told("2027-02-25"), ["- 곧: 윤달 (2월 28일)"]);
  assert.deepEqual(await told("2027-02-28"), ["- 오늘: 윤달"]);
  assert.deepEqual(await told("2028-02-26"), ["- 곧: 윤달 (2월 29일)"]);
  assert.deepEqual(await told("2028-02-28"), []);
  assert.deepEqual(await told("2028-02-29"), ["- 오늘: 윤달"]);
});

test("what a phone sends replaces the list, with only short names and real days in it", (t) => {
  const { state, send, known, names } = birthdays(t);
  send([
    ...[
      null,
      { name: "날짜 없음" },
      { day: "05-03" },
      { name: " ", day: "05-03" },
    ],
    ...people("틀림 02-30, 틀림 13-01, 틀림 00-10, 틀림 5-3, 틀림 aa-bb"),
    {
      name: "\u202e김\n\n서연\0 ",
      day: "05-03",
      phone: "010-0000-0000",
      year: 1990,
    },
    { name: "🎂".repeat(41), day: "02-29" },
  ]);
  assert.deepEqual(names(), ["김 서연", "🎂".repeat(40)]);
  assert.deepEqual(Object.keys(state.db.one("SELECT * FROM birthdays")), [
    ...["name", "day", "told"],
  ]);
  const first = known()!.id;
  send(people("가 05-03, 나 05-04"), first);
  assert.deepEqual(names(), ["가", "나"]);
  // 연락처에서 지운 사람은 함께 없어진다.
  send(people("나 05-04"), first);
  assert.deepEqual(names(), ["나"]);
  // 다른 폰에서 새로 켜면 앞의 폰이 보낸 것은 받지 않는다.
  send(people("다 05-05"));
  assert.notEqual(known()!.id, first);
  send(people("가 05-03"), first);
  assert.deepEqual(names(), ["다"]);
  assert.throws(() => send("가"), /저장하지 못했어요/);
  for (const id of ["", "가", {}, "a".repeat(65)])
    assert.throws(() => send([], id), /저장하지 못했어요/);
  assert.deepEqual(names(), ["다"]);
  send(
    Array.from({ length: 1001 }, (_, i) => ({ name: `${i}`, day: "05-03" })),
  );
  assert.equal(known()?.count, 1000);
});

test("turning it off deletes the birthdays, also from past cards, and nothing brings them back", async (t) => {
  const { state, send, known, names, told, cards } = birthdays(t);
  send(people("가나 12-28"));
  const { id } = known()!;
  await told("12-25");
  state.db.saveTask("발표 자료", "");
  assert.deepEqual(await told("12-28"), ["- 오늘: 가나"]);
  const payments = "\n\n정기 결제 (메일로 짐작한 날짜예요)\n- a · 1,000원";
  state.db.write("UPDATE briefings SET text=text||?", payments);
  addNote(state.db, "제안", title, 0, "suggestion");
  // 메일 연결을 해제하면 결제만, 생일을 끄면 생일만 지운다. 다른 카드는 건드리지 않는다.
  forgetPayments(state.db);
  const texts = () => cards().map((card) => card.text);
  assert.equal(texts().filter((text) => text.includes(title)).length, 2);
  assert.doesNotMatch(texts().join(), /결제/);
  send(null);
  assert.equal(known(), null);
  assert.deepEqual(names(), []);
  assert.deepEqual(texts(), [
    "12월 28일 월요일 아침 브리핑\n\n할 일\n- 발표 자료",
  ]);
  const notes = "SELECT text FROM briefings WHERE kind='suggestion'";
  assert.equal(state.db.one(notes)?.text, title);
  send(people("가나 12-28"), id);
  assert.equal(known(), null);
  assert.deepEqual(names(), []);
});

test("no model reads a birthday, and none is told while the briefing is off", async (t) => {
  const { state, send, told, at, cards } = birthdays(t);
  send(people("가나 12-28"));
  await told("12-25");
  planAction(state.db, { action: "goal", text: "발표" });
  await at("25T13:00");
  assert.match(JSON.stringify(state.input.previous), /아침 브리핑/);
  assert.doesNotMatch(JSON.stringify(state.input), /가나|생일/);
  const said = JSON.stringify(state.db.all("SELECT * FROM messages"));
  assert.doesNotMatch(said, /가나|생일/);
  planAction(state.db, { action: "morning", value: "off" });
  assert.deepEqual(await told("12-28"), []);
  assert.equal(cards().length, 1);
});

test("a day with only a birthday stays out of the chat, also when Google could not be read", async (t) => {
  const { state, send, told } = birthdays(t);
  state.missed = true;
  send(people("가나 12-24"));
  assert.deepEqual(await told("12-24"), ["- 오늘: 가나"]);
  const said = "SELECT text FROM messages WHERE source LIKE 'morning/%'";
  assert.deepEqual(state.db.all(said), []);
  state.db.saveTask("발표 자료", "");
  await told("12-25");
  assert.equal(state.db.all(said).length, 1);
});
