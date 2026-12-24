import { birthdayTitle, eraseFromCards } from "./card-only";
import { Problem, stripDirectionalControls } from "./domain";
import { today } from "./frequency";
import { dated, dayOf, days } from "./payments";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

/** 폰 연락처의 생일. day는 "05-03"이고, told는 앞두고 알린 생일의 해다. */
type Row = { name: string; day: string; told: number };

export const birthdaySchema = [
  "CREATE TABLE IF NOT EXISTS birthdays(name TEXT NOT NULL, day TEXT NOT NULL, told INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(name,day))",
];

const most = 1000,
  nameLength = 40;
/** 앞두고 알리기 시작하는 날과, 한 줄에 적는 사람. 나머지는 수로 쓴다. */
const ahead = 3,
  shown = 3;

/** 켜져 있으면 사람 수와, 폰이 켤 때마다 새로 정한 번호. 폰은 자기가 켠 번호일 때만 연락처를 다시 본다. */
export function birthdays(db: Store) {
  const id = setting(db, "birthdays");
  if (!id) return null;
  return { id, count: db.one("SELECT count(*) n FROM birthdays").n };
}

const isDay = (day: unknown) => {
  if (typeof day !== "string" || !/^\d\d-\d\d$/.test(day)) return false;
  const [month, date] = day.split("-").map(Number);
  return dayOf(2000, month - 1, date) === "2000-" + day;
};
/**
 * 폰이 보낸 목록으로 통째로 바꾼다. on이면 그 번호로 켜는 것이고, 목록이 null이면 끄고 지우는 것이다.
 * 켜는 것이 아닌데 그사이 끄거나 다른 폰에서 켰으면 번호가 달라 받지 않는다.
 */
export function saveBirthdays(
  db: Store,
  b: Record<string, unknown>,
  now: number,
) {
  const { people, id, on } = b;
  const named = typeof id === "string" && /^[\w-]{1,64}$/.test(id);
  if (people !== null && !(named && Array.isArray(people)))
    throw new Problem("생일을 저장하지 못했어요. 다시 시도해 주세요.");
  if (people && on !== true && id !== setting(db, "birthdays")) return;
  const before: Row[] = db.all("SELECT * FROM birthdays");
  db.write("DELETE FROM birthdays");
  if (!people) {
    storeSetting(db, "birthdays", "");
    return eraseFromCards(db, birthdayTitle);
  }
  storeSetting(db, "birthdays", String(id));
  const { date } = today(db, now);
  // 끌 때 사람마다 알린 해도 지웠으니, 마지막으로 앞두고 알린 날에 이미 가까웠던 생일은 알린 것으로 본다.
  const last = before.length ? "" : setting(db, "birthdaysTold");
  for (const person of people.slice(0, most)) {
    if (typeof person?.name !== "string" || !isDay(person.day)) continue;
    const text = stripDirectionalControls(person.name);
    const letters = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
    const name = [...letters].slice(0, nameLength).join("");
    const old = before.find((x) => x.name === name && x.day === person.day);
    const on = next(person.day, date);
    const told = last && days(last, on) <= ahead ? yearOf(on) : 0;
    if (name)
      db.write(
        "INSERT OR IGNORE INTO birthdays VALUES(?,?,?)",
        ...[name, person.day, old?.told ?? told],
      );
  }
}

const yearOf = (date: string) => Number(date.slice(0, 4));
/** 다가오는 생일. 2월 29일은 평년에 2월 28일로 본다. */
function next(day: string, date: string) {
  const [month, on] = day.split("-").map(Number);
  const year = yearOf(date);
  const coming = dayOf(year, month - 1, on);
  return coming < date ? dayOf(year + 1, month - 1, on) : coming;
}
/** 아침 브리핑에 쓸 줄과, 앞두고 이름을 적는 사람. 수로만 적은 사람은 다음 날 다시 적는다. */
export function dueBirthdays(db: Store, now: number) {
  const { date } = today(db, now);
  const rows: Row[] = db.all("SELECT * FROM birthdays ORDER BY name");
  const all = rows
    .map((row) => ({ ...row, on: next(row.day, date) }))
    .sort((a, b) => a.on.localeCompare(b.on));
  const soon = all.filter(({ on, told }) => {
    const left = days(date, on);
    return left > 0 && left <= ahead && told !== yearOf(on);
  });
  const line = (label: string, names: string[]) => {
    const rest = names.length - shown;
    const list = names.slice(0, shown);
    if (rest > 0) list.push(`그 밖에 ${rest}명`);
    return names.length ? [`${label}: ${list.join(", ")}`] : [];
  };
  return {
    lines: [
      ...line(
        "오늘",
        all.filter(({ on }) => on === date).map(({ name }) => name),
      ),
      ...line(
        "곧",
        soon.map(({ name, on }) => `${name} (${dated(on, date)})`),
      ),
    ],
    soon: soon.slice(0, shown),
    date,
  };
}
export function settleBirthdays(
  db: Store,
  { soon, date }: ReturnType<typeof dueBirthdays>,
) {
  if (soon.length) storeSetting(db, "birthdaysTold", date);
  for (const { name, day, on } of soon)
    db.write(
      "UPDATE birthdays SET told=? WHERE name=? AND day=?",
      ...[yearOf(on), name, day],
    );
}
