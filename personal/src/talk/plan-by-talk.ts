import { clean, Problem } from "../domain";
import { frequency } from "../frequency";
import { morningHour } from "../morning";
import { planAction } from "../planner";
import { setting } from "../settings";
import type { Store } from "../store";

/** 비서가 먼저 말하는 것에 관한 지금의 설정. */
export function assistantSettings(db: Store) {
  return {
    speaksFirst: setting(db, "proactive") !== "off",
    howOften: frequency(db).label,
    morningBriefingHour: morningHour(db),
    interests: setting(db, "interests"),
    newsTopic: setting(db, "newsTopic"),
  };
}

type Asked = Record<string, unknown>;

/**
 * 대화에서 부탁한 변경. 규칙은 화면이 쓰는 함수에 있고, 여기서는 비서의 말을 그 요청으로 옮겨
 * 바뀐 뒤의 모습을 돌려준다.
 */
export function changePlan(db: Store, asked: Asked, now = Date.now()) {
  const { action, text, id } = asked;
  const task = (id: string) =>
    db.one("SELECT id,title,due,done FROM tasks WHERE id=?", id);
  const goal = (id: string) =>
    db.one("SELECT id,title,progress FROM plans WHERE id=?", id);
  const change = <T>(look: () => T, request: Asked) => {
    const before = look();
    planAction(db, request, now);
    return { before, after: look() };
  };
  const changeSettings = (request: Asked) =>
    change(() => assistantSettings(db), request);
  switch (action) {
    case "list": {
      const words = typeof text === "string" ? text.trim() : "";
      const found = db.tasks().filter(({ title }) => title.includes(words));
      return {
        tasks: found.slice(0, 100),
        moreTasks: Math.max(0, found.length - 100),
        goals: db.all("SELECT id,title,progress FROM plans ORDER BY progress"),
        checks: db.all("SELECT title,at FROM followups ORDER BY at"),
        settings: assistantSettings(db),
      };
    }
    // 비서가 답을 받지 못해 다시 불러도 같은 것이 둘이 되지 않게 한다.
    case "add_task": {
      const title = clean(text, 180);
      const due = String(asked.due ?? "");
      const same = db.one(
        "SELECT id FROM tasks WHERE title=? AND due=? AND done=0",
        title,
        due,
      );
      const added = same?.id ?? db.saveTask(title, due);
      return { task: task(added), already: !!same };
    }
    case "add_goal": {
      const title = clean(text, 120);
      const find = () =>
        db.one(
          "SELECT id FROM plans WHERE title=? AND progress<100 ORDER BY created DESC",
          title,
        )?.id;
      const same = find();
      if (!same) planAction(db, { action: "goal", text: title }, now);
      return { goal: goal(same ?? find()), already: !!same };
    }
    case "finish_task":
    case "reopen_task": {
      const before = task(clean(id));
      if (!before) throw new Problem("할 일을 찾을 수 없어요.");
      db.finishTask(before.id, action === "finish_task");
      return { before, after: task(before.id) };
    }
    case "set_goal_progress":
      return change(() => goal(clean(id)), {
        action: "progress",
        id,
        value: asked.progress,
      });
    case "check_later": {
      const at = now + Number(asked.minutes) * 60_000;
      planAction(db, { action: "later", text, at }, now);
      const when = new Date(at).toLocaleString("ko-KR", {
        timeZone: "Asia/Seoul",
      });
      return { check: { title: clean(text), when } };
    }
    case "set_interests":
      return changeSettings({
        action: "preferences",
        enabled: assistantSettings(db).speaksFirst,
        text,
      });
    case "set_speaks_first":
      return changeSettings({
        action: "preferences",
        enabled: asked.on,
        text: assistantSettings(db).interests,
      });
    case "set_news_topic":
      if (typeof text !== "string")
        throw new Problem("소식 주제를 알려 주세요.");
      return changeSettings({ action: "newsTopic", text });
    case "set_morning_briefing":
      return changeSettings({ action: "morning", value: asked.hour });
    default:
      throw new Problem("요청한 작업을 찾지 못했어요.");
  }
}
