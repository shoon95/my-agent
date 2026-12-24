import { findSensitiveText } from "@rakazo/core";
import { nearGap, type Upcoming, upcomingLimit } from "./activity";
import { mayTell, today } from "./frequency";
import { type Event, readEvent } from "./meeting-prep";
import { hash, type Pair, pairText, shown, tellPairs } from "./overlaps";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

const minute = 60_000;
/** 어림한 시간에 더해 두는 여유(분). 이만큼도 남지 않으면 알린다. */
const spare = 10;
/** 하루에 묻는 횟수와 한 번에 묻는 쌍. */
const asksPerDay = 5;
const pairsPerAsk = 20;

// 두 장소의 번호와 어림한 분. 모델이 모르겠다고 했으면 minutes가 null이다. 장소 이름은 두지 않는다.
export const travelSchema = [
  "CREATE TABLE IF NOT EXISTS travel_times(pair TEXT PRIMARY KEY, minutes INTEGER, at INTEGER NOT NULL)",
];

/** 옮겨 갈 필요가 없는 자리. */
const online =
  /https?:|www\.|화상|온라인|비대면|원격|전화|통화|줌|구글\s*미트|팀즈|\b(?:zoom|meet|teams|webex|skype|discord|online|virtual|remote|phone|call)\b/i;
/** 메일 주소, 전화번호, 주민등록번호. 다른 비밀값은 findSensitiveText가 찾는다. 번지와 우편번호는 이보다 짧다. */
const contact = /@|(?:\d[^\p{L}\p{N},]*){9}/u;

/** 일정의 장소. 갈 곳이 아니거나 모델에 보내면 안 되는 글이면 빈 글이다. 장소 칸이 없는 옛 본체에서도 그렇다. */
function readPlace({ placeIsText, values }: Upcoming) {
  const { location } = JSON.parse(values ?? "{}");
  if (!placeIsText || typeof location !== "string") return "";
  const place = location.normalize("NFKC").replace(/\s+/g, " ").trim();
  const unfit = place.length > 300 || online.test(place) || contact.test(place);
  return unfit || findSensitiveText(place).length ? "" : place;
}
/** 띄어쓰기와 문장 부호만 다른 장소는 같은 곳으로 본다. */
const bare = (place: string) =>
  place.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const places = (pair: Pair) => pair.map(({ place }) => place!);
const gap = ([a, b]: Pair) => (b.at - a.end!) / minute;
/** 두 장소의 번호. 가는 길과 오는 길이 같다. */
const route = (names: string[]) => hash(names.map(bare));

/**
 * 이어서 옮겨 가야 하는 두 일정. 장소가 없는 일정은 건너뛰고 그다음과 짝짓는다. 그 일정이 어디서 있든 앞 일정이
 * 끝나고 뒤 일정이 시작하기 전에 옮겨 가야 하는 것은 같다.
 */
function trips(events: Event[]) {
  return events.slice(1).flatMap((b, i): Pair[] => {
    const a = events[i];
    const wait = a.end === null ? -1 : b.at - a.end;
    const [from, to] = places([a, b]).map(bare);
    // 뒤 일정이 언제 끝나는지는 상관없다.
    return wait < 0 || wait > nearGap || from === to
      ? []
      : [[a, { ...b, end: null }]];
  });
}

/** 구글 지도의 대중교통 길찾기. */
function directions([origin, destination]: string[]) {
  const query = { api: "1", origin, destination, travelmode: "transit" };
  return (
    "https://www.google.com/maps/dir/?" + new URLSearchParams(query).toString()
  );
}

/**
 * 이어진 두 일정의 사이가 옮겨 가기에 모자라 보이면 한 번 알린다. 걸리는 시간은 모델이 장소 이름만 보고 어림하고,
 * 어느 두 곳을 물을지와 모자란지는 여기서 정한다. 알리는 방식은 겹치는 일정과 같다.
 */
export function tellTravel(
  db: Store,
  core: { upcoming?: Upcoming[]; nearby?: Upcoming[] } | null,
  now = Date.now(),
) {
  if (!core) return false;
  // 아직 가져가지 않은 것은 방금 읽은 달력으로 새로 맡긴다. 그사이 지우거나 고쳤거나 읽을 수 없게 된 장소는 보내지 않는다.
  dropAsk(db);
  if (!core.upcoming) return false;
  const { upcoming, nearby = [] } = core;
  const rows = [...upcoming, ...nearby]
    .filter(({ at }) => at > now)
    .sort((a, b) => a.at - b.at);
  // 자리가 모자랐으면 마지막으로 읽은 가까운 일정부터는 빠진 것이 있다. 풀지 못한 일정부터는 알린 것을 잊지 않는다.
  const full = upcoming.length + nearby.length > upcomingLimit;
  const cut = full ? (nearby.at(-1)?.at ?? 0) : Infinity;
  const sealed = rows.find(({ values }) => values === null)?.at ?? Infinity;
  const pairs = trips(
    rows
      .filter(({ at }) => at < cut)
      .flatMap((row) =>
        readEvent(row).map((event) => ({
          ...event,
          place: readPlace(row),
        })),
      )
      .filter(({ place }) => bare(place)),
  );
  const times = new Map<string, number | null>(
    db
      .all("SELECT pair,minutes FROM travel_times")
      .map(({ pair, minutes }) => [pair, minutes]),
  );
  const guess = (pair: Pair) => times.get(route(places(pair)));
  const waiting = pairs.filter((pair) => guess(pair) === undefined);
  const late = pairs.filter((pair) => {
    const minutes = guess(pair);
    return typeof minutes === "number" && minutes + spare > gap(pair);
  });
  const write = (fresh: Pair[]) => {
    const text = pairText(db, now, fresh, {
      title: "이동 시간이 모자랄 수 있는 일정이 있어요",
      more: (pair) => [
        `사이 ${Math.floor(gap(pair))}분, 이동은 어림 ${guess(pair)}분`,
      ],
      rest: "이 더 있어요",
    });
    const note = "이동 시간은 AI가 장소 이름만 보고 어림했어요.";
    const links = fresh
      .slice(0, shown)
      .map(places)
      .map((names) => `- ${names.join(" → ")}: ${directions(names)}`);
    return {
      card: `${text}\n\n${note} 길찾기 링크는 개인 대화에 있어요.`,
      talk: `${text}\n\n${note}\n\n${["길찾기", ...links].join("\n")}`,
    };
  };
  const seen = Math.min(cut, sealed);
  const told = tellPairs(db, "travel", late, { seen, waiting, write }, now);
  ask(db, waiting, now);
  return told;
}

/** 오늘 물은 횟수와, 그 가운데 답을 받은 횟수. 답을 받지 못했으면 그날은 다시 묻지 않는다. */
function asks(db: Store, now: number) {
  const { date } = today(db, now);
  const last = JSON.parse(setting(db, "travelAsked") || "{}");
  return last.date === date ? last : { date, asked: 0, answered: 0 };
}
function mayAsk(db: Store, now: number) {
  const { asked, answered } = asks(db, now);
  return mayTell(db, "travel", now) && asked < asksPerDay && asked === answered;
}
/** 맡겼지만 아직 가져가지 않은 것을 지운다. */
export function dropAsk(db: Store) {
  db.write("DELETE FROM jobs WHERE kind='travel' AND lease IS NULL");
}
/** 아직 모르는 길을 모아 한 번 맡긴다. 작업에는 장소 이름만 적고, 끝나면 작업과 함께 지운다. */
function ask(db: Store, waiting: Pair[], now: number) {
  if (
    !waiting.length ||
    !mayAsk(db, now) ||
    db.one("SELECT 1 FROM jobs WHERE kind='travel'") ||
    db.one("SELECT count(*) n FROM jobs").n >= 24
  )
    return;
  const routes = new Map(
    waiting.map(places).map((names) => [route(names), names]),
  );
  const pairs = [...routes.values()].slice(0, pairsPerAsk);
  db.enqueue("home", "travel", JSON.stringify({ pairs }));
}
/** 작업자가 가져갈 때 한 번으로 센다. 그 사이에 물을 수 없게 됐으면 false다. */
export function countAsk(db: Store, now: number) {
  if (!mayAsk(db, now)) return false;
  const { asked, ...rest } = asks(db, now);
  storeSetting(
    db,
    "travelAsked",
    JSON.stringify({ ...rest, asked: asked + 1 }),
  );
  return true;
}
/** 모델의 답을 적는다. 1~600의 정수가 아니면 모르는 길이고, 물은 수와 다르면 답을 받지 못한 것으로 본다. */
export function saveTimes(
  db: Store,
  request: string,
  text: string,
  now = Date.now(),
) {
  const { pairs }: { pairs: string[][] } = JSON.parse(request);
  let minutes: unknown;
  try {
    ({ minutes } = JSON.parse(text));
  } catch {
    return;
  }
  if (!Array.isArray(minutes) || minutes.length !== pairs.length) return;
  pairs.forEach((names, i) => {
    const time = minutes[i];
    const known = Number.isInteger(time) && time >= 1 && time <= 600;
    db.write(
      "INSERT OR REPLACE INTO travel_times VALUES(?,?,?)",
      route(names),
      known ? time : null,
      now,
    );
  });
  const last = JSON.parse(setting(db, "travelAsked") || "{}");
  storeSetting(
    db,
    "travelAsked",
    JSON.stringify({ ...last, answered: last.asked }),
  );
}
