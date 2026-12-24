import { quietHoursEnd } from "../../packages/core/src/primitives/quiet-hours";
import {
  DAY_MS,
  instantOfWallTime,
  validTimezoneOrUtc,
  wallTime,
} from "../../packages/core/src/primitives/time";
import type { QuietSetting } from "./activity";
import { Problem } from "./domain";
import { setting, storeSetting, wake } from "./settings";
import type { Store } from "./store";

const minute = 60_000,
  day = 1440 * minute;

/**
 * 단계마다 하루에 먼저 거는 말의 상한과, 새 소식을 다시 살펴보기까지의 간격.
 * 간격은 말을 하루에 나누고, 할 말이 없던 날에도 모델 호출을 묶는다.
 */
const steps = [
  { value: "less", label: "적게", perDay: 1, gap: 240 * minute },
  { value: "normal", label: "보통", perDay: 3, gap: 120 * minute },
  { value: "more", label: "자주", perDay: 6, gap: 30 * minute },
];

// 먼저 건 말의 시각만 둔다. briefings에서 세면 사용자가 정한 알림과 섞이고, 메일을 해제할 때 수가 바뀐다.
export const frequencySchema = [
  "CREATE TABLE IF NOT EXISTS talks(at INTEGER NOT NULL)",
];

function level(db: Store) {
  const at = steps.findIndex((s) => s.value === setting(db, "frequency"));
  return at < 0 ? 1 : at;
}
export function frequency(db: Store) {
  return steps[level(db)];
}

/** 사용자 시간대의 오늘. at(시)는 오늘 그 시각이고, at(24)는 내일 0시다. */
export function today(db: Store, now: number) {
  const zone = validTimezoneOrUtc(setting(db, "timezone") || "Asia/Seoul");
  const start = Math.floor(wallTime(now, zone) / DAY_MS) * DAY_MS;
  const at = (hour: number) =>
    instantOfWallTime(start + hour * 60 * minute, zone);
  return { zone, date: new Date(start).toISOString().slice(0, 10), at };
}
/** 메일을 어떻게 읽는지 알리는 카드가 오늘 이미 왔는지. 하루에 하나만 보낸다. */
export function noticed(db: Store, now: number) {
  return !!db.one(
    "SELECT 1 FROM briefings WHERE kind='notice' AND at>=?",
    today(db, now).at(0),
  );
}
/** 오늘 더 걸 수 있는 말. */
export function talksLeft(db: Store, now: number) {
  const { n } = db.one(
    "SELECT count(*) n FROM talks WHERE at>=?",
    today(db, now).at(0),
  );
  return Math.max(0, frequency(db).perDay - n);
}
/** 그 시간대의 요일과 시각. 주가 달라도 같은 요일 같은 때면 같은 수다. */
export const timeOfWeek = (at: number, zone: string) =>
  wallTime(at, zone) % (7 * day);
/** 이 종류의 카드를 지금 보내도 되는지. 하루에 고른 "먼저 말 걸기" 횟수까지고, 다른 말로 몫을 다 썼어도 된다. */
export function mayTell(db: Store, kind: string, now: number) {
  if (setting(db, "proactive") === "off" || quietEnd(db, new Date(now)))
    return false;
  const { n } = db.one(
    "SELECT count(*) n FROM briefings WHERE kind=? AND at>=?",
    kind,
    today(db, now).at(0),
  );
  return n < frequency(db).perDay;
}
export function countTalk(db: Store, now: number) {
  db.write("DELETE FROM talks WHERE at<?", now - 2 * day);
  db.write("INSERT INTO talks VALUES(?)", now);
}

/** 지금이 방해 금지 시간이면 끝나는 때, 아니면 null. */
export function quietEnd(db: Store, now: Date) {
  const hours: QuietSetting | null = JSON.parse(
    setting(db, "quietHours") || "null",
  );
  return quietHoursEnd(hours, hours?.timezone, now);
}

export function setFrequency(db: Store, value: unknown, now: number) {
  const to = steps.findIndex((s) => s.value === value);
  if (to < 0) throw new Problem("먼저 말 거는 횟수를 다시 선택해 주세요.");
  const raised = to > level(db);
  storeSetting(db, "frequency", steps[to].value);
  if (!raised) return;
  // 늘리면 미뤄 둔 소식을 새 간격으로 다시 본다.
  storeSetting(db, "wake", "");
  wake(db, now);
}

/** 대화에서 부탁한 변경. 한 단계만 움직이고, 같은 실행이 다시 부르면 처음 결과를 준다. */
export function moveFrequency(db: Store, change: unknown, run: string) {
  return db.atomic(() => {
    // 다른 실행이 끼어들 수 있어 최근 것 몇 개를 둔다. 하나만 두던 때의 값은 배열이 아니다.
    const moves = [JSON.parse(setting(db, "frequencyMove") || "[]")].flat();
    const done = moves.find((m) => m.run === run);
    if (done) return done.result;
    const before = frequency(db);
    const move = change === "more" ? 1 : change === "less" ? -1 : 0;
    const to = level(db) + move;
    if (steps[to]) setFrequency(db, steps[to].value, Date.now());
    const after = frequency(db);
    const result = {
      before: before.label,
      after: after.label,
      perDay: after.perDay,
    };
    const kept = [...moves, { run, result }].slice(-20);
    storeSetting(db, "frequencyMove", JSON.stringify(kept));
    return result;
  });
}
