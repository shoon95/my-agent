import assert from "node:assert/strict";
import * as fs from "node:fs";
import test, { type TestContext } from "node:test";
import {
  chiefContext,
  dropUnclaimed,
  pruneTransient,
  withCore,
} from "../src/continuity";
import { dueDate } from "../src/due-date";
import { dashboard, planAction } from "../src/planner";
import type { Said, Written } from "../src/promises";
import { setting, storeSetting, wake } from "../src/settings";
import { sentRead } from "../src/unanswered";
import { Mailbox } from "../src/sources";
import { korea, mornings } from "./morning.test";
import "./nudges.test";

const heading = "메일과 회의에서 나온 일 (이미 하셨나요?)";
/** 12월에 보낸 메일. 대화를 적지 않으면 새로 쓴 메일이다. */
const wrote = (
  id: string,
  at: string,
  text: string,
  more: Partial<Written> = {},
): Written => ({
  mail: `<${id}@x>`,
  thread: `<${id}@x>`,
  to: "kim@example.com",
  title: "견적 문의",
  text,
  at: korea(at),
  ...more,
});
/** 약속이라고 고르는 모델. */
const picks = ({ said = [] }: { said?: Said[] }) => ({
  promises: said.flatMap(({ text }, n) => (/부탁/.test(text) ? [] : [n + 1])),
});
const lines = (text = "") =>
  text.split("\n").filter((line) => /^- (?:“|그 밖에)/.test(line));

test("a date is read only when the sentence names one day", () => {
  // 12월 17일은 목요일이다.
  const cases: [text: string, due: string, alone?: string][] = [
    ["오늘 중으로 보낼게요", "12-17"],
    ["내일까지 견적서 보내 드릴게요", "12-18"],
    ["내일 오후 3시까지 보내 드리겠습니다", "12-18"],
    ["내일모레 드릴게요", "12-19"],
    ["금요일까지", "12-18"],
    ["목요일까지 드릴게요", "12-24"],
    ["이번 주 토요일까지", "12-19"],
    ["다음 주 수요일 오전까지", "12-23"],
    ["12월 18일(금)까지", "12-18", "12-18"],
    ["12월 21일 월요일에 보내 드릴게요", "12-21", "12-21"],
    ["12/18(금) 오전까지", "12-18", "12-18"],
    ["18일(금)까지 드릴게요", "12-18"],
    // 전날까지다. 시각이 있으면 그날이다.
    ["금요일 전까지 드릴게요", "12-17"],
    ["금요일 3시 전까지 드릴게요", "12-18"],
    // "까지"가 붙은 날이 기한이다.
    ["월요일 회의 자료 내일까지 보낼게요", "12-18"],
    ["지난 금요일 자료 내일 보낼게요", "12-18"],
    ["1월 5일까지", "2027-01-05", "2027-01-05"],
    ["3일까지 드릴게요", "2027-01-03"],
    // 해를 적었으면 그 해다.
    ["2027년 12월 24일까지", "2027-12-24", "2027-12-24"],
    ["27년 12월 24일까지", "2027-12-24", "2027-12-24"],
    ["내년 12월 24일까지", "2027-12-24"],
    ["내년 12/24까지", "2027-12-24"],
    ["내년 사업 계획은 12월 24일까지", "12-24"],
    ["2027/12/24까지", "2027-12-24", "2027-12-24"],
  ];
  for (const none of [
    "미정",
    "이번 주 화요일",
    "이번 주 안에 드릴게요",
    "지난주 금요일 회의 자료 보내 드릴게요",
    "매주 월요일에 보내 드릴게요",
    "월요일 회의와 수요일 회의 자료를 보내 드릴게요",
    "오늘 말씀하신 자료 보내 드릴게요",
    "12월 3일 회의 자료 보낼게요",
    "2025년 12월 24일 자료 보낼게요",
    "작년 12월 24일 자료 보낼게요",
    "1999년 12월 31일 자료 보낼게요",
    "12월 40일까지",
    "내일모레부터 3일 정도 걸릴 것 같아요",
    "3일 안에 보낼게요",
    "1/3은 끝냈어요",
  ])
    cases.push([none, ""]);
  const full = (due = "") => (due.length === 5 ? "2026-" + due : due);
  for (const [text, due, alone] of cases) {
    assert.equal(dueDate(text, "2026-12-17"), full(due), text);
    assert.equal(
      dueDate(text, "2026-12-17", { relative: false }),
      full(alone),
      text,
    );
  }
  // 기한만 적는 칸에서는 "오늘"이 기한이다.
  for (const [limit, due, alone] of [
    ["오늘", "2026-12-17", ""],
    ["12/24", "2026-12-24", "2026-12-24"],
    ["2027/12/24", "2027-12-24", "2027-12-24"],
    ["24일", "2026-12-24", ""],
    ["12/24 착수, 12/25 내로", "2026-12-25", "2026-12-25"],
    // 올린 녹화는 언제 한 회의인지 몰라 "내년"이 몇 년인지도 모른다.
    ["내년 1월 5일", "2027-01-05", ""],
    // 하루로 정하지 않은 칸이다. "까지"가 붙은 날이 있으면 그날이다.
    ["12월 24일 또는 12월 25일", "", ""],
    ["12/24 또는 25일", "", ""],
    ["12/24(목요일)까지 또는 25일까지", "", ""],
    ["12월 24일(목요일) 이후", "", ""],
    ["12/24 또는 12/25까지", "2026-12-25", "2026-12-25"],
    ["12/24 후 3일 이내", "", ""],
    ["1/23 정도, 3일 안에", "", ""],
  ]) {
    assert.equal(dueDate(limit, "2026-12-17", { field: true }), due, limit);
    const undated = { relative: false, field: true };
    assert.equal(dueDate(limit, "2026-12-17", undated), alone, limit);
  }
});

test("what I said I would do comes up once, on its day or three weekdays later", async (t) => {
  const { state, at, cards, reopen } = mornings(t);
  const long = "길".repeat(80) + " 다시 연락드리겠습니다.";
  state.written = [
    wrote(
      "a",
      "22T10:00",
      "안녕하세요.\n목요일까지 견적서 보내 드릴게요. 회신 부탁드려요!",
    ),
    wrote("b", "22T11:00", long + "\n담당자와 이야기해 보고", {
      to: "lee@example.com 외 2명",
      title: "",
    }),
    wrote("c", "22T12:00", "목요일까지 검토 부탁드립니다."),
  ];
  state.answer = (input) => ({
    ...picks(input),
    promises: [...picks(input).promises, 9, "x"],
  });
  assert.equal(await at("23T08:00"), 0);
  // 약속일 수 있는 문장만 넘긴다. 인사와 메일 전체, 메일의 번호는 넘기지 않는다.
  assert.doesNotMatch(JSON.stringify(state.input), /@x>|"read"/);
  assert.deepEqual(
    state.input.said.map(({ text, due }: Said) => [text, due]),
    [
      ["목요일까지 견적서 보내 드릴게요.", "2026-12-24"],
      [long, ""],
      ["목요일까지 검토 부탁드립니다.", "2026-12-24"],
    ],
  );
  assert.equal(state.asked.length, 1);
  assert.equal(await at("24T08:00"), 1);
  assert.equal(
    cards()[0].text,
    `12월 24일 목요일 아침 브리핑\n\n${heading}\n- “목요일까지 견적서 보내 드릴게요.” · 견적 문의 · kim@example.com · 12월 22일에 보냄 · 기한 오늘`,
  );
  reopen();
  // 12월 22일에서 평일 사흘 뒤다. 모델은 다시 부르지 않는다.
  assert.equal(await at("25T08:00"), 2);
  assert.deepEqual(lines(cards()[1].text), [
    `- “…${"길".repeat(66)} 다시 연락드리겠습니다.” · 제목 없음 · lee@example.com 외 2명 · 12월 22일에 보냄`,
  ]);
  for (const day of [26, 27, 28, 29, 30]) await at(day + "T08:00");
  assert.deepEqual([cards().length, state.asked.length], [2, 1]);
});

test("a day the model fails is looked at again, and a quiet day does not call it", async (t) => {
  const { state, at, cards } = mornings(t);
  const start = setting(state.db, "sentRead");
  state.written = [wrote("a", "22T10:00", "오늘까지 보내 드릴게요.")];
  state.answer = () => "실패";
  await at("23T08:00");
  assert.equal(setting(state.db, "sentRead"), start);
  state.answer = picks;
  // 기한이 지난 뒤에 찾았어도 다음 아침에 알린다.
  await at("24T08:00");
  assert.match(cards()[0].text, /기한 12월 22일/);
  assert.equal(sentRead(state.db).at, korea("22T10:00"));
  state.written.push(
    wrote("b", "24T10:00", "네, 감사하겠습니다. 잘 알겠습니다."),
  );
  await at("25T08:00");
  assert.deepEqual([state.asked.length, cards().length], [2, 1]);
  assert.equal(sentRead(state.db).at, korea("24T10:00"));
});

test("writing again in the same thread drops the earlier promise", async (t) => {
  const { state, at, cards } = mornings(t);
  state.answer = picks;
  const thread = "<first@x>";
  state.written = [
    wrote("a", "21T10:00", "24일까지 보내 드릴게요.", { thread }),
    wrote("b", "22T10:00", "24일까지 시안을 드릴게요."),
    wrote("c", "22T11:00", "24일까지 도면을 드릴게요.", {
      thread: "<second@x>",
    }),
    wrote("d", "22T12:00", "도면 보냈어요. 24일까지 모형도 드릴게요.", {
      thread: "<second@x>",
    }),
  ];
  await at("23T08:00");
  state.written.push(wrote("e", "23T10:00", "자료 보냅니다.", { thread }));
  await at("24T08:00");
  assert.deepEqual(
    lines(cards()[0].text).map((line) => line.split("”")[0]),
    ["- “24일까지 시안을 드릴게요.", "- “24일까지 모형도 드릴게요."],
  );
});

test("money, sign-in and card numbers are neither sent to the model nor kept", async (t) => {
  const { state, at } = mornings(t);
  state.answer = picks;
  state.written = [
    wrote("a", "22T10:00", "내일까지 계좌로 이체해 드릴게요."),
    wrote("b", "22T10:01", "내일 드릴게요. 비밀번호: abcd1234!"),
    wrote("c", "22T10:02", "내일까지 드릴게요.", { title: "인증번호 안내" }),
    wrote("d", "22T10:03", "내일까지 시안 드릴게요.\n010-1234-5678"),
    wrote("e", "22T10:04", "암호: abcd1234!로 이렇게 해 둘게요."),
  ];
  await at("23T08:00");
  assert.deepEqual(
    state.input.said.map((x: Said) => x.text),
    ["내일 드릴게요.", "내일까지 시안 드릴게요."],
  );
});

test("tasks written in a meeting's notes come up with who is named there", async (t) => {
  const { state, at, cards } = mornings(t);
  const { db } = state;
  const meet = (id: string, time: string, kind: string, tasks: string[]) => {
    db.write(
      "INSERT INTO rooms(id,title,kind,created,status) VALUES(?,?,?,?,'ready')",
      ...[id, "주간 회의", kind, korea(time)],
    );
    t.mock.timers.setTime(korea(time));
    const notes = [
      "# 회의록",
      "## 할 일\n" + tasks.join("\n"),
      "## 다음\n- 없음",
    ];
    db.add(id, "notes", notes.join("\n\n"), "notes/" + id);
  };
  meet("old", "22T09:00", "meet", ["- 담당 미정 · 옛일 · 기한 24일까지 〔1〕"]);
  await at("23T08:00");
  meet("weekly", "23T10:00", "meet", [
    "- 담당 미정 · 발표 · 자료 보내기 · 기한 내일 〔1, 2〕",
    "- 김하나 · 장소 잡기 · 기한 미정 〔3〕",
    "- 김하나 · 장소 잡기 · 기한 미정 〔5〕",
    "- 박두리 · 장소 잡기 · 기한 미정 〔6〕",
    "- 박두리 · 장소 잡기 · 기한 30일까지 〔7〕",
    "- 담당 미정 · 비밀번호: abcd1234! 바꾸기 · 기한 내일 〔4〕",
  ]);
  meet("file", "23T11:00", "upload", [
    "- 담당 미정 · 시안 고치기 · 기한 12월 24일 〔1〕",
    "- 담당 미정 · 언제인지 모름 · 기한 내일 〔2〕",
  ]);
  meet("empty", "23T12:00", "meet", ["- 확인된 할 일 없음"]);
  meet("same", "23T12:30", "meet", [
    "- 박두리 · 장소 잡기 · 기한 24일까지 〔1〕",
  ]);
  meet("gone", "23T13:00", "meet", [
    "- 담당 미정 · 지운 회의의 일 · 기한 내일 〔1〕",
  ]);
  await at("24T07:55");
  db.write("DELETE FROM rooms WHERE id='gone'");
  await at("24T08:00");
  assert.deepEqual(lines(cards()[0].text), [
    "- “발표 · 자료 보내기” · 주간 회의 · 12월 23일 회의에서 나온 할 일 · 담당 미정 · 기한 오늘",
    "- “시안 고치기” · 주간 회의 · 12월 23일에 올린 회의에서 나온 할 일 · 담당 미정 · 기한 오늘",
    "- “장소 잡기” · 주간 회의 · 12월 23일 회의에서 나온 할 일 · 담당 박두리 · 기한 오늘",
  ]);
  db.write("DELETE FROM rooms WHERE id='file'");
  // 기한이 없거나 알 수 없으면 평일 사흘 뒤다. 회의를 지우면 함께 지워진다.
  await at("28T08:00");
  assert.deepEqual(lines(cards()[1].text), [
    "- “장소 잡기” · 주간 회의 · 12월 23일 회의에서 나온 할 일 · 담당 김하나",
    "- “장소 잡기” · 주간 회의 · 12월 23일 회의에서 나온 할 일 · 담당 박두리",
  ]);
  await at("30T08:00");
  assert.deepEqual(lines(cards()[2].text), [
    "- “장소 잡기” · 주간 회의 · 12월 23일 회의에서 나온 할 일 · 담당 박두리 · 기한 오늘",
  ]);
  // 저녁 회의에서 "오늘"까지라고 한 일은 다음 날 아침에 묻는다.
  meet("late", "30T18:00", "meet", [
    "- 김하나 · 자료 보내기 · 기한 오늘 〔1〕",
  ]);
  await at("31T08:00");
  assert.match(lines(cards()[3].text).join(), /자료 보내기.*기한 12월 30일$/);
  assert.ok(state.asked.every(({ reason }) => reason !== "morning"));
});

test("what is already on the to-do list is not told twice, and three are named a day", async (t) => {
  const { state, at, cards } = mornings(t);
  const { db } = state;
  state.answer = picks;
  t.mock.timers.setTime(korea("21T09:00"));
  db.saveTask("견적서 보내기", "");
  db.saveTask("시안 보내기", "");
  db.saveTask("보고", "");
  db.write("UPDATE tasks SET done=1 WHERE title='시안 보내기'");
  state.written = ["견적서", "시안", "도면", "모형", "보고서"].map((name, n) =>
    wrote(name, `22T1${n}:00`, `24일까지 ${name} 보내 드릴게요.`),
  );
  await at("23T08:00");
  db.saveTask("도면 보내기", "");
  db.write("UPDATE tasks SET done=1 WHERE title='도면 보내기'");
  state.written.push(wrote("일정", "23T10:00", "24일까지 일정 보내 드릴게요."));
  const names = (n: number) =>
    lines(cards().at(n)?.text).map(
      (line) => /까지 (\S+)|그 밖에.*/.exec(line)![1] ?? line,
    );
  await at("24T08:00");
  // 끝낸 할 일은 약속보다 먼저 만든 것이면 다른 일이다.
  assert.deepEqual(names(-1), ["시안", "모형", "보고서", "- 그 밖에 1개"]);
  await at("25T08:00");
  assert.deepEqual(names(-1), ["일정"]);
  // 할 일을 스스로 만들지 않는다.
  assert.equal(db.tasks().length, 4);
});

test("today lists what is left, late ones first, and what was taken off is not told", async (t) => {
  const { state, at, cards, reopen } = mornings(t);
  const list = () => dashboard(state.db).promises;
  const move = (n: number, to: string, from: "left" | "removed" = "left") =>
    planAction(state.db, { action: "promise", id: list()[from][n].id, to });
  const names = (from: "left" | "removed" = "left") =>
    list()[from].map(({ text }) => /다시|\S+(?= 보내)/.exec(text)![0]);
  const none = { summary: "남은 일이 없어요", left: [], removed: [] };
  assert.deepEqual(list(), none);
  state.answer = picks;
  state.written = [
    wrote("a", "21T10:00", "다시 연락드리겠습니다.", {
      to: "lee@example.com 외 2명",
      title: "",
    }),
    wrote("b", "21T11:00", "28일까지 도면 보내 드릴게요."),
    wrote("c", "21T12:00", "내일까지 견적서 보내 드릴게요."),
    wrote("d", "21T13:00", "24일까지 시안 보내 드릴게요."),
  ];
  await at("23T08:00");
  assert.equal(list().summary, "4개, 기한 지남 1개");
  await at("24T08:00");
  // 브리핑에서 알린 것도 남는다. 표가 생기기 전의 저장소도 그대로 열린다.
  assert.equal(cards().length, 2);
  state.db.write("DROP TABLE promise_removed");
  reopen();
  planAction(state.db, { action: "morning", value: "off" });
  assert.equal(list().summary, "4개, 기한 지남 1개, 오늘까지 1개");
  // 화면 위의 날짜와 기한은 같은 시간대의 오늘로 본다.
  storeSetting(state.db, "timezone", "America/New_York");
  assert.equal(dashboard(state.db).today, "2026-12-23");
  assert.equal(list().summary, "4개, 기한 지남 1개");
  storeSetting(state.db, "timezone", "Asia/Seoul");
  assert.equal(dashboard(state.db).today, "2026-12-24");
  assert.deepEqual(
    list().left.map(({ text, detail }) => [text, detail]),
    [
      [
        "“내일까지 견적서 보내 드릴게요.”",
        "기한 12월 22일 (지났어요)\n견적 문의 · kim@example.com · 12월 21일에 보냄",
      ],
      [
        "“24일까지 시안 보내 드릴게요.”",
        "기한 오늘\n견적 문의 · kim@example.com · 12월 21일에 보냄",
      ],
      [
        "“28일까지 도면 보내 드릴게요.”",
        "기한 12월 28일\n견적 문의 · kim@example.com · 12월 21일에 보냄",
      ],
      [
        "“다시 연락드리겠습니다.”",
        "제목 없음 · lee@example.com 외 2명 · 12월 21일에 보냄",
      ],
    ],
  );
  move(2, "remove");
  t.mock.timers.tick(1);
  move(0, "remove");
  assert.deepEqual(names(), ["시안", "다시"]);
  assert.deepEqual(names("removed"), ["견적서", "도면"]);
  assert.equal(list().summary, "2개, 오늘까지 1개");
  planAction(state.db, { action: "morning", value: "8" });
  assert.equal(await at("28T08:00"), 2);
  move(1, "restore", "removed");
  assert.deepEqual(names(), ["시안", "도면", "다시"]);
  assert.equal(await at("29T08:00"), 3);
  assert.match(lines(cards()[2].text).join(), /도면.* · 기한 12월 28일$/);
  for (const wrong of [
    { id: "x", to: "remove" },
    { id: list().left[0].id, to: "x" },
    { id: list().left[0].id, to: ["reply"] },
    { id: list().left[0].id, to: ["remove"] },
  ])
    assert.throws(
      () => planAction(state.db, { action: "promise", ...wrong }),
      /찾지 못했어요/,
    );
  // 되살릴 수 있는 것은 마지막에 뺀 다섯 개다.
  state.written = ["하나", "둘째", "셋째", "넷째", "다섯", "여섯"].map(
    (name, n) => wrote(name, `29T1${n}:00`, `30일까지 ${name} 보내 드릴게요.`),
  );
  await at("30T08:00");
  while (list().left.length) {
    t.mock.timers.tick(1);
    move(0, "remove");
  }
  assert.deepEqual(names("removed"), ["다시", "여섯", "다섯", "넷째", "셋째"]);
});

test("one moved to the to-do list leaves today's list and comes back only by hand", async (t) => {
  const { state, at } = mornings(t);
  const { db } = state;
  const list = () => dashboard(db).promises;
  state.answer = picks;
  const long = "길".repeat(200) + " 연락드릴게요.";
  await at("22T08:00");
  db.write(
    "INSERT INTO rooms(id,title,kind,created,status) VALUES('m','회의','meet',?,'ready')",
    Date.now(),
  );
  const notes = [
    "- 김하나 · 회식 · 기한 미정 〔1〕",
    "- 담당 미정 · 회의 장소 잡기 · 기한 미정 〔2〕",
    "- 박두리 · 회식 · 기한 미정 〔3〕",
  ];
  db.add("m", "notes", ["## 할 일", ...notes].join("\n"), "notes/m");
  db.saveTask("장소 잡기", "");
  state.written = [
    wrote("a", "22T10:00", "24일까지 보내 드릴게요."),
    wrote("b", "22T11:00", long),
    wrote("c", "22T12:00", "24일까지 도면 보내 드릴게요."),
  ];
  await at("23T08:00");
  storeSetting(db, "wake", "");
  assert.equal(list().left.length, 5);
  for (const [n, { id }] of list().left.entries()) {
    const action = { action: "promise", id, to: "task" };
    planAction(db, action);
    // 글이 같아도 다른 사람이 맡은 일은 남는다.
    assert.equal(list().left.length, 4 - n);
    // 답을 못 받아 다시 눌러도 할 일은 하나다.
    assert.throws(() => planAction(db, action), /찾지 못했어요/);
  }
  assert.deepEqual(
    [list().left, list().removed, list().summary],
    [[], [], "남은 일이 없어요"],
  );
  assert.deepEqual(
    db
      .tasks()
      .map(({ title, due }) => [title, due])
      .sort(),
    [
      ["24일까지 도면 보내 드릴게요. · kim@example.com", "2026-12-24"],
      ["24일까지 보내 드릴게요. · kim@example.com", "2026-12-24"],
      ["…" + `${long} · kim@example.com`.slice(-179), ""],
      ["장소 잡기", ""],
      ["회식", ""],
      ["회식", ""],
    ],
  );
  // 할 일에 넣었다고 모델을 부르지 않는다.
  assert.equal(setting(db, "wake"), "");
  db.write("DELETE FROM tasks");
  // 손으로 쓴 할 일에 가려 있던 것은 다시 보이고, 옮긴 것은 뺀 채로 둔다.
  assert.deepEqual(
    list().left.map(({ text }) => text),
    ["“회의 장소 잡기”"],
  );
  const meal = list().removed.find(({ detail }) => /김하나/.test(detail))!;
  assert.match(meal.detail, /^회의 · .*회의에서 나온 할 일 · 담당 김하나$/);
  planAction(db, { action: "promise", id: meal.id, to: "restore" });
  assert.deepEqual(
    list().left.find(({ id }) => id === meal.id),
    meal,
  );
});

/** 약속을 하나씩 찾아 둔 아침. 답장 초안은 모델 자리에서 job을 받아 직접 답한다. */
async function promised(t: TestContext, ...mails: Written[]) {
  const morning = mornings(t);
  const { state, at } = morning;
  const { db } = state;
  state.answer = picks;
  state.written = mails;
  await at("23T08:00");
  storeSetting(db, "wake", "");
  const left = (n = 0) => dashboard(db).promises.left[n];
  const press = (id = left().id) =>
    planAction(db, { action: "promise", id, to: "reply" });
  const answer = (reply: unknown) => {
    const job = db.claim("server")!;
    const text = typeof reply === "string" ? reply : JSON.stringify(reply);
    db.finish(job.id, job.lease, text, false, [{ title: "할 일", due: "" }]);
  };
  const count = (table: string) => db.one(`SELECT count(*) n FROM ${table}`).n;
  return { ...morning, db, left, press, answer, count };
}
const quote = "24일까지 견적서 보내 드릴게요.";

test("a reply is drafted when asked, from four things only", async (t) => {
  const { db, state, at, left, press, answer, count } = await promised(
    t,
    wrote("a", "22T10:00", quote),
    wrote("b", "22T11:00", "25일까지 일정표 보내 드릴게요.", {
      to: "lee@example.com 외 2명",
      title: "RE: 일정\n 조율",
    }),
    wrote("c", "22T12:00", "다시 연락드리겠습니다.", {
      to: "x".repeat(83) + "@example.com",
      title: "",
    }),
  );
  planAction(db, { action: "memory", text: "내가 남긴 기억" });
  db.saveTask("다른 할 일", "");
  db.add("home", "user", "개인 대화에서 한 말");
  const none = { state: "none", text: "", at: 0 };
  assert.deepEqual(
    [0, 1, 2].map((n) => left(n).reply),
    [
      { ...none, to: "kim@example.com", subject: "Re: 견적 문의" },
      { ...none, to: "", subject: "RE: 일정 조율" },
      { ...none, to: "", subject: "" },
    ],
  );
  const tables = ["messages", "suggestions", "library", "work_log", "tasks"];
  const before = tables.map(count);
  press();
  press();
  assert.equal(left().reply?.state, "writing");
  assert.deepEqual([count("jobs"), db.claim("mac")], [1, null]);
  const job = db.claim("server")!;
  const { id, lease, ...rest } = job;
  assert.deepEqual(rest, {
    room: "home",
    kind: "reply",
    request: JSON.stringify({
      promise: quote,
      subject: "견적 문의",
      sent: "2026-12-22",
      due: "2026-12-24",
    }),
    attempt: 0,
    context: {},
  });
  const read = () => assert.fail("본체의 글을 읽지 않는다");
  assert.equal(await withCore(db, job, read), job);
  const text = "안녕하세요.\n[견적서 파일]을 보내 드립니다.";
  db.finish(id, lease, JSON.stringify({ reply: `${text}\n` }), false, [
    { title: "모델이 만든 할 일", due: "" },
  ]);
  assert.deepEqual(left().reply, {
    state: "ready",
    to: "kim@example.com",
    subject: "Re: 견적 문의",
    text,
    at: Date.now(),
  });
  // 초안은 약속에만 붙는다. 다른 곳에 남거나 비서의 다른 자료로 가지 않는다.
  assert.deepEqual([tables.map(count), count("jobs")], [before, 0]);
  wake(db);
  await at("23T13:00");
  assert.equal(state.input.reason, "news");
  for (const other of [state.input, chiefContext(db), db.chatContext("home")])
    assert.doesNotMatch(JSON.stringify(other), /견적서 파일/);
  // 다시 쓰면 앞의 글은 사라진다.
  press();
  assert.deepEqual([left().reply?.state, left().reply?.text], ["writing", ""]);
  answer({ reply: "새 글" });
  assert.equal(left().reply?.text, "새 글");
});

test("a draft that fails is not tried again until asked, at most twenty a day", async (t) => {
  const { db, left, press, answer, count } = await promised(
    t,
    wrote("a", "22T10:00", quote),
  );
  const messages = count("messages");
  const failed = () => {
    assert.deepEqual([left().reply?.state, left().reply?.text], ["failed", ""]);
    assert.deepEqual([count("jobs"), count("messages")], [0, messages]);
  };
  const wrong = [
    ...[
      "글만 준 답",
      "null",
      {},
      { reply: "" },
      { reply: " \n" },
      { reply: 1 },
    ],
    { reply: "길".repeat(1201) },
  ];
  for (const reply of wrong) {
    press();
    answer(reply);
    failed();
  }
  press();
  const job = db.claim("server")!;
  const late = JSON.stringify({ reply: "실패한 답에 든 글" });
  db.finish(job.id, job.lease, late, true, [], undefined, true);
  failed();
  // 아무도 가져가지 않으면 5분 뒤에 그만둔다. 가져간 것은 건드리지 않는다.
  press();
  const later = (minutes: number) => Date.now() + minutes * 60_000;
  assert.equal(dropUnclaimed(db, later(5)), false);
  assert.equal(dropUnclaimed(db, later(5) + 1), true);
  failed();
  // 정리하기 전에 가져가려 해도 늦은 것은 넘기지 않는다.
  press();
  assert.equal(db.claim("server", later(5) + 1), null);
  assert.equal(dropUnclaimed(db, later(5) + 1), true);
  failed();
  press();
  db.claim("server");
  assert.equal(dropUnclaimed(db, later(60)), false);
  db.enqueue("home", "listen");
  assert.equal(dropUnclaimed(db, later(1.5)), false);
  assert.equal(dropUnclaimed(db, later(1.5) + 1), true);
  db.write("DELETE FROM jobs");
  for (let n = 11; n < 20; n++) {
    press();
    answer({ reply: "길".repeat(1200) });
  }
  assert.throws(() => press(), /하루에 20번까지/);
  assert.deepEqual([left().reply?.state, count("jobs")], ["ready", 0]);
  t.mock.timers.setTime(korea("23T23:59"));
  assert.throws(() => press(), /하루에 20번까지/);
  t.mock.timers.setTime(korea("24T00:00"));
  press();
  assert.equal(left().reply?.state, "writing");
});

test("a draft goes away with its promise and comes back with it", async (t) => {
  const { db, left, press, answer, count } = await promised(
    t,
    wrote("a", "22T10:00", quote),
    wrote("b", "22T11:00", "25일까지 일정표 보내 드릴게요."),
  );
  const move = (id: string, to: string) =>
    planAction(db, { action: "promise", id, to });
  const { id } = left();
  press();
  answer({ reply: "보내 드립니다." });
  // 끝냈거나 할 일로 옮긴 것에는 쓰지 않고, 되살리면 쓴 글이 그대로 있다.
  for (const to of ["remove", "task"]) {
    move(id, to);
    db.write("DELETE FROM tasks");
    assert.throws(() => press(id), /찾지 못했어요/);
    move(id, "restore");
    assert.equal(left().reply?.text, "보내 드립니다.");
  }
  // 넘기기 전에 약속이 지워지면 모델에 보내지 않고, 쓰는 사이에 지워지면 받은 글을 버린다.
  const second = left(1).id;
  press(second);
  db.write("DELETE FROM promises WHERE id=?", second);
  assert.equal(db.claim("server"), null);
  assert.equal(count("jobs"), 0);
  press();
  const job = db.claim("server")!;
  db.write("DELETE FROM promises");
  db.finish(job.id, job.lease, JSON.stringify({ reply: "늦은 글" }));
  assert.deepEqual([count("promise_replies"), count("jobs")], [0, 0]);
  // 회의에서 나온 일에는 답장할 메일이 없다.
  db.write(
    "INSERT INTO rooms(id,title,kind,created,status) VALUES('m','회의','meet',0,'ready')",
  );
  db.write(
    "INSERT INTO promises(id,room,text,who,title,at,due) VALUES('p','m','자료 보내기','','회의',?,'')",
    Date.now(),
  );
  assert.deepEqual([left().id, left().reply], ["p", undefined]);
  assert.throws(() => press(), /찾지 못했어요/);
});

test("one that was only counted still comes up after the server was off for long", async (t) => {
  const { state, at, cards } = mornings(t);
  state.answer = picks;
  state.written = ["견적서", "시안", "도면", "모형"].map((name, n) =>
    wrote(name, `14T1${n}:00`, `15일까지 ${name} 보내 드릴게요.`),
  );
  await at("25T08:00");
  assert.match(cards()[0].text, /그 밖에 1개/);
  await at("26T08:00");
  assert.match(lines(cards()[1].text).join(), /모형.*기한 12월 15일/);
});

test("disconnecting mail erases its promises, and time erases the rest", async (t) => {
  const { state, at, cards } = mornings(t);
  const { db } = state;
  state.answer = picks;
  const count = () => db.one("SELECT count(*) n FROM promises").n;
  await at("22T08:00");
  const note = "- 담당 미정 · 정리하기 · 기한 2027년 2월 1일 〔1〕";
  db.write(
    "INSERT INTO rooms(id,title,kind,created,status) VALUES('m','회의','meet',?,'ready')",
    Date.now(),
  );
  db.add("m", "notes", "## 할 일\n" + note, "notes/m");
  state.written = [wrote("a", "22T10:00", "24일까지 보내 드릴게요.")];
  await at("23T08:00");
  assert.equal(count(), 2);
  const removed = () => db.one("SELECT count(*) n FROM promise_removed").n;
  for (const { id } of dashboard(db).promises.left)
    planAction(db, { action: "promise", id, to: "remove" });
  assert.equal(removed(), 2);
  const dir = fs.mkdtempSync("/tmp/promises-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 문장마다 거르므로, 제목이나 다른 문장이 걸려도 메일은 돌려준다.
  const row = wrote("b", "23T07:00", "결제 뒤에 연락드릴게요.", {
    title: "입금",
  });
  const query = async () => [row];
  const mailbox = new Mailbox(db, dir, "member", "fake", query);
  const mail = "example@naver.com";
  await mailbox.check({
    action: "attachMail",
    mail,
    password: "notARealSecret",
  });
  t.mock.timers.setTime(korea("23T08:01"));
  const ask = { since: 0, until: 0, done: [], after: 0, read: [], told: [] };
  assert.deepEqual(await mailbox.check({}, ask), [row]);
  mailbox.disconnect();
  assert.deepEqual([count(), removed()], [1, 1]);
  // 다시 연결해도 이미 읽은 메일은 다시 읽지 않는다.
  await at("24T08:00");
  assert.deepEqual([cards().length, count()], [0, 1]);
  assert.equal(state.asks.at(-1)?.after, korea("22T10:00"));
  const [day, due] = [86_400_000, Date.parse("2027-02-01")];
  // 읽은 메일의 번호도 30일이 지나면 지운다. 어디까지 읽었는지는 남긴다.
  const last = korea("22T10:00");
  pruneTransient(db, last + 30 * day);
  assert.deepEqual(sentRead(db), { at: last, ids: ["<a@x>"] });
  pruneTransient(db, last + 30 * day + 1);
  assert.deepEqual(sentRead(db), { at: last, ids: [] });
  pruneTransient(db, due + 30 * day);
  assert.equal(count(), 1);
  pruneTransient(db, due + 31 * day);
  assert.deepEqual([count(), removed()], [0, 0]);
});

test("nothing is read or told while the briefing is off", async (t) => {
  const { state, at } = mornings(t);
  state.written = [wrote("a", "22T10:00", "오늘까지 보내 드릴게요.")];
  planAction(state.db, { action: "morning", value: "off" });
  await at("23T08:00");
  assert.ok(state.asks.every((ask) => !ask));
  assert.deepEqual(
    state.asked.map((x) => x.reason).filter((x) => x === "morning"),
    [],
  );
  assert.doesNotMatch(JSON.stringify(dashboard(state.db)), /이미 하셨나요/);
});

test("mail sent at the same moment as the last one read is still read the next day", async (t) => {
  const { state, at } = mornings(t);
  state.answer = picks;
  const send = (name: string, sent = "22T10:00") =>
    state.written.push(wrote(name, sent, `28일까지 ${name} 보낼게요.`));
  const said = () => state.input.said.map(({ text }: Said) => text.slice(6, 8));
  send("하나");
  await at("23T08:00");
  send("둘째");
  await at("24T08:00");
  assert.deepEqual(said(), ["둘째"]);
  send("셋째");
  await at("25T08:00");
  assert.deepEqual(said(), ["셋째"]);
  assert.deepEqual(state.asks.at(-1)?.read, ["<하나@x>", "<둘째@x>"]);
  // 적어 두는 것은 마지막 때에 보낸 메일뿐이라 쌓이지 않는다.
  send("넷째", "25T09:00");
  send("다섯", "25T10:00");
  await at("26T08:00");
  assert.deepEqual(sentRead(state.db).ids, ["<다섯@x>"]);
});

test("the assistant's own check reads holidays from the day it is told", async (t) => {
  const { state, at } = mornings(t);
  storeSetting(state.db, "timezone", "America/New_York");
  // 서울은 18일 아침이고 뉴욕은 아직 17일이다.
  t.mock.timers.setTime(korea("18T08:50"));
  state.db.saveTask("자료 정리", "");
  await at("18T09:00");
  assert.equal(state.input.today, "2026-12-18");
  assert.equal(state.input.holidays.at(-1).date, "2027-01-01");
});

test("a task left over from a deleted meeting does not hide what someone else took on", async (t) => {
  const { state, at } = mornings(t);
  const { db } = state;
  const left = () => dashboard(db).promises.left;
  await at("22T08:00");
  for (const [id, who] of [
    ["m", "김하나"],
    ["n", "박두리"],
  ]) {
    db.write(
      "INSERT INTO rooms(id,title,kind,created,status) VALUES(?,'회의','meet',?,'ready')",
      ...[id, Date.now()],
    );
    const line = `- ${who} · 회식 · 기한 미정 〔1〕`;
    db.add(id, "notes", "## 할 일\n" + line, "notes/" + id);
  }
  await at("23T08:00");
  const { id } = left().find(({ detail }) => /김하나/.test(detail))!;
  planAction(db, { action: "promise", id, to: "task" });
  db.write("DELETE FROM rooms WHERE id='m'");
  assert.equal(left().length, 1);
  assert.match(left()[0].detail, /박두리/);
  db.write("UPDATE tasks SET done=1");
  assert.equal(left().length, 1);
});
