import assert from "node:assert/strict";
import test from "node:test";
import { chiefContext } from "../src/continuity";
import { Problem } from "../src/domain";
import { changePlan } from "../src/talk/plan-by-talk";
import { dashboard, planAction } from "../src/planner";
import { setting } from "../src/settings";
import { Store } from "../src/store";

const now = Date.parse("2026-12-27T09:00:00+09:00");
function plan() {
  const db = new Store(":memory:");
  const say = (asked: Record<string, unknown>): any =>
    changePlan(db, asked, now);
  return { db, say, seen: () => dashboard(db, now) };
}

test("a task said in chat is added once, finished and reopened by its id", () => {
  const { db, say, seen } = plan();
  const milk = { action: "add_task", text: " 우유 사기 ", due: "2026-12-30" };
  const { task, already } = say(milk);
  assert.equal(already, false);
  assert.deepEqual(
    { ...task, id: "" },
    { id: "", title: "우유 사기", due: "2026-12-30", done: 0 },
  );
  assert.deepEqual(say(milk), { task, already: true });
  assert.equal(seen().tasks.length, 1);

  const done = say({ action: "finish_task", id: task.id });
  assert.deepEqual([done.before.done, done.after.done], [0, 1]);
  // 끝낸 할 일은 대화 자료에 없어 목록에서 찾는다.
  assert.deepEqual(chiefContext(db).tasks, []);
  const [found] = say({ action: "list" }).tasks;
  say({ action: "reopen_task", id: found.id });
  assert.equal(seen().tasks[0].done, 0);

  // 끝낸 것과 이름이 같은 새 할 일은 따로 넣는다.
  say({ action: "finish_task", id: task.id });
  assert.equal(say(milk).already, false);
  assert.equal(seen().tasks.length, 2);
});

test("a finished task is found by its words behind a hundred open ones", () => {
  const { db, say } = plan();
  db.finishTask(say({ action: "add_task", text: "여권 갱신" }).task.id, true);
  for (let i = 0; i < 100; i++) db.saveTask(`할 일 ${i}`, "");
  const all = say({ action: "list" });
  assert.deepEqual([all.tasks.length, all.moreTasks], [100, 1]);
  const [found] = say({ action: "list", text: "여권" }).tasks;
  assert.deepEqual([found.title, found.done], ["여권 갱신", 1]);
});

test("a goal said in chat moves from one progress to the next", () => {
  const { db, say, seen } = plan();
  const { goal } = say({ action: "add_goal", text: "책 쓰기" });
  assert.equal(say({ action: "add_goal", text: "책 쓰기" }).already, true);
  assert.equal(chiefContext(db).goals[0].id, goal.id);
  const move = (progress: number) =>
    say({ action: "set_goal_progress", id: goal.id, progress });
  move(30);
  const moved = move(100);
  assert.deepEqual([moved.before.progress, moved.after.progress], [30, 100]);
  assert.equal(seen().goals.length, 1);
});

test("a subject is checked again after the minutes asked for", () => {
  const { say, seen } = plan();
  const asked = { action: "check_later", text: "항공권 가격", minutes: 180 };
  assert.match(say(asked).check.when, /12\. 27\. 오후 12:00/);
  const [check] = seen().followups;
  assert.deepEqual(
    [check.title, check.at, check.automatic],
    ["항공권 가격", now + 180 * 60_000, 0],
  );
});

test("one setting changes and the others stay", () => {
  const { db, say, seen } = plan();
  planAction(db, { action: "preferences", enabled: true, text: "등산" }, now);
  const quiet = say({ action: "set_speaks_first", on: false });
  assert.deepEqual(quiet, {
    before: { ...quiet.after, speaksFirst: true },
    after: { ...quiet.before, speaksFirst: false },
  });
  assert.equal(quiet.after.interests, "등산");
  say({ action: "set_interests", text: "등산, 커피" });
  assert.deepEqual([seen().enabled, seen().interests], [false, "등산, 커피"]);
  // 꺼 둔 채 관심사를 바꿔도 직접 부탁한 소식 확인은 남는다.
  const news = () => db.one("SELECT count(*) n FROM jobs WHERE kind='news'").n;
  say({ action: "set_news_topic", text: "로봇" });
  say({ action: "set_interests", text: "등산, 커피" });
  assert.equal(news(), 1);
  say({ action: "set_speaks_first", on: true });
  say({ action: "set_morning_briefing", hour: "off" });
  say({ action: "set_news_topic", text: "로봇 청소기" });
  assert.deepEqual(
    [seen().enabled, seen().interests, seen().morning, seen().newsTopic],
    [true, "등산, 커피", "off", "로봇 청소기"],
  );
  say({ action: "set_news_topic", text: "" });
  assert.equal(setting(db, "newsTopic"), "");
});

test("what the screen refuses is refused in chat, and nothing changes", () => {
  const { say, seen } = plan();
  say({ action: "set_news_topic", text: "로봇 청소기" });
  const before = seen();
  for (const asked of [
    { action: "add_task", text: "우유 사기", due: "내일" },
    { action: "add_task" },
    { action: "finish_task", id: "none" },
    { action: "set_goal_progress", id: "none", progress: 10 },
    { action: "check_later", text: "항공권", minutes: 5 },
    { action: "check_later", text: "항공권" },
    { action: "set_news_topic" },
    { action: "set_speaks_first" },
    { action: "set_interests" },
    { action: "set_morning_briefing", hour: "13" },
    { action: "remove_goal", id: "none" },
  ])
    assert.throws(() => say(asked), Problem, JSON.stringify(asked));
  assert.deepEqual(seen(), before);
});
