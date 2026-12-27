import { existsSync } from "node:fs";
import { join } from "node:path";
import { instantOfWallTime } from "../../packages/core/src/primitives/time";
import {
  type Calendar,
  type CalendarEntry,
  joinGrace,
  prepLead,
  type Upcoming,
  uuid,
} from "./activity";
import { runInCore } from "./core-text";
import { added, type Event, eventId, oneLine } from "./meeting-prep";

/** 본체가 준 일정(packages/adapters의 GoogleEvent). 종일 일정의 시각은 날짜다. */
export type GoogleEvent = {
  connection: string;
  /** 어느 달력에서 읽었는지. 옛 본체는 주지 않는다. */
  calendar?: string;
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  notes: string;
  /** 화상 회의 칸의 주소와 장소. 옛 본체는 주지 않는다. */
  meeting?: string;
  place?: string;
  people: string[];
};
/** missed는 연결했지만 읽지 못한 것이 있다는 뜻이다. unread면 본체를 부르지 못해 연결했는지도 모른다. */
export type Google = {
  events: GoogleEvent[];
  missed: boolean;
  unread?: true;
};
export type GoogleCalendar = (from: number, to: number) => Promise<Google>;

const untitled = "제목 없는 일정";
const none: Google = { events: [], missed: false };
const texts = ["connection", "id", "title", "start", "end", "notes"] as const;
const isEvent = (value: Partial<GoogleEvent> | null) =>
  !!value &&
  texts.every((key) => typeof value[key] === "string") &&
  typeof value.allDay === "boolean" &&
  Array.isArray(value.people);

/**
 * 혼자 쓰는 공간에 연결한 구글 캘린더. 로그인은 본체에 있어 본체 api 컨테이너의 고정 코드로 읽는다. 본체를 부르지
 * 못했거나 읽는 함수가 없는 옛 본체면 일정이 없고 unread다.
 */
export function readGoogle(
  root: string,
  code: string,
  account: string,
): GoogleCalendar {
  return async (from, to) => {
    const cwd = join(root, "..", "rakazo-core");
    if (!uuid.test(account) || !existsSync(join(cwd, "compose.yaml")))
      return none;
    try {
      const { stdout } = await runInCore(
        cwd,
        join(code, "ops/google-calendar.mjs"),
        [account, String(from), String(to)],
        { timeout: 45000, maxBuffer: 10_000_000 },
      );
      const google: Google = JSON.parse(stdout);
      if (!google.events.every(isEvent)) throw new Error("unexpected calendar");
      return google;
    } catch {
      // 오류에 일정 제목이 섞일 수 있어 내용은 남기지 않는다.
      console.warn("google calendar unavailable");
      return { ...none, unread: true };
    }
  };
}

export type WholeDay = (
  from: number,
  to: number,
  zone: string,
) => Promise<{ entries: CalendarEntry[]; missed?: boolean }>;
/** 본체 달력과 구글 캘린더의 하루. zone은 종일 일정의 날짜를 세는 시간대다. */
export function wholeDay(own: Calendar, google: GoogleCalendar): WholeDay {
  return async (from, to, zone) => {
    const [mine, { events, missed }] = await Promise.all([
      own(from, to),
      google(from, to),
    ]);
    const time = (text: string, allDay: boolean) =>
      allDay
        ? instantOfWallTime(Date.parse(text), zone)
        : Math.floor(Date.parse(text));
    const theirs = events
      .map(({ title, start, end, allDay }) => ({
        title: title.trim() || untitled,
        at: time(start, allDay),
        end: time(end, allDay),
        allDay,
      }))
      // 구글은 종일 일정을 그 달력의 시간대로 골라, 옆 날의 것이 섞일 수 있다.
      .filter(({ at, end }) => at < to && (end > from || at >= from));
    // 봇이 들어가는 회의는 본체에 이름이 없다. 같은 때 시작하는 구글 일정이 있으면 그 일정이다.
    const left = mine.filter(
      ({ unnamed, at }) =>
        !unnamed || !theirs.some((e) => !e.allDay && e.at === at),
    );
    const entries: CalendarEntry[] = [...left, ...added(left, theirs)];
    return { entries: entries.sort((a, b) => a.at - b.at), missed };
  };
}

/** 이보다 많은 사람이 모이는 일정은 참석자의 메일이라는 것만으로 관련이 있다고 보지 않는다. */
const fewPeople = 3;
/** 준비물을 찾을 일정으로 읽는다. 이름이 없거나 종일이면 뺀다. */
export function readGoogleEvent(event: GoogleEvent): Event[] {
  const { connection, title, start, end, allDay, notes, people } = event;
  if (allDay || !title.trim()) return [];
  const at = Math.floor(Date.parse(start));
  const until = Math.floor(Date.parse(end));
  // 메모는 HTML일 수 있고, 회의 도구가 넣은 주소의 낱말은 일정의 내용이 아니다.
  const memo = notes.replace(/<[^>]*>/g, " ").replace(/https?:\/\/\S+/g, " ");
  return [
    {
      // 같은 회의도 계정마다 번호가 다르다. 어느 계정에서 읽든 같은 카드가 되게 이름과 끝으로 만든다.
      id: eventId({ id: `google/${until}/${oneLine(title)}`, at }),
      connection,
      at,
      end: until,
      title,
      memo,
      people: people.length > fewPeople ? [] : people,
    },
  ];
}

/** 구글 일정의 id와 질문에 적는 번호는 이렇게 시작한다. 본체 일정의 id에는 "/"가 없다. */
export const fromGoogle = "google/";
/**
 * 구글에서 읽은 회의. connections는 지금 있는 연결이고, unsure면 다 읽지 못해 그 연결의 없는 일정이 취소됐는지 모른다.
 */
export type Meetings = {
  events: Upcoming[];
  connections: string[];
  unsure: boolean;
};
/**
 * 참가할지 물을 일정으로 읽는다. 같은 일정이라도 연결이 달라지면 다른 일정이다. 종일이면 뺀다. 화상 회의 칸을 채웠으면
 * 그 주소만 본다. Zoom으로 바꾼 회의의 메모에 옛 Meet 주소가 남아 있을 수 있다.
 */
function readGoogleMeeting(event: GoogleEvent): Upcoming[] {
  const { connection, id, start, end, allDay, meeting } = event;
  const title = event.title.trim() || untitled;
  const where = [event.calendar ?? "", id].map(encodeURIComponent).join("/");
  const written = { location: event.place, notes: event.notes };
  if (allDay) return [];
  return [
    {
      id: `${fromGoogle}${connection}/${where}`,
      at: Math.floor(Date.parse(start)),
      end: Math.floor(Date.parse(end)),
      titleFields: ["title"],
      placeIsText: true,
      values: JSON.stringify({
        title,
        ...(meeting ? { location: meeting } : written),
      }),
    },
  ];
}
/** connections에 있는 연결에서 읽은 회의만 남긴다. */
function meetings(google: Google, connections: string[]): Meetings {
  const mine = google.events.filter((e) => connections.includes(e.connection));
  return {
    events: mine.flatMap(readGoogleMeeting),
    connections,
    unsure: google.missed || !!google.unread,
  };
}
type Core = { upcoming?: Upcoming[]; started?: Upcoming[]; google?: string[] };
/**
 * 승인한 회의에 들어가기 직전에 그대로 있는지 보려고, 막 시작한 회의까지 바로 읽는다. 본체를 읽지 못했으면 undefined다.
 * 구글이 늦는 사이에 연결을 해제할 수 있어, 지금 있는 연결은 구글을 다 읽은 뒤에 본체에서 읽는다.
 */
export async function readStarted(
  readCore: () => Promise<Core | null>,
  readGoogle: GoogleCalendar | undefined,
) {
  const now = Date.now();
  const google = await readGoogle?.(now - joinGrace - 60_000, now + 60_000);
  const core = await readCore();
  if (!core?.upcoming) return;
  return {
    own: [...core.upcoming, ...(core.started ?? [])],
    google: google && meetings(google, core.google ?? []),
  };
}

const reread = 10 * 60_000;
/**
 * 곧 시작하는 구글 일정. 부를 때마다 지난번에 읽은 것을 바로 주고, 10분이 지났으면 뒤에서 다시 읽는다. 구글이 늦어도
 * 부른 쪽은 기다리지 않는다. 다음에 읽을 때까지 다가올 일정도 있도록 그만큼 앞까지 읽는다. connections는 지금 있는
 * 연결이고, 그새 해제한 연결에서 읽은 일정은 주지 않는다. wanted가 false면 새로 읽지 않는다.
 */
export function googleSoon(read: GoogleCalendar) {
  let last = -Infinity;
  let google: Google = { ...none, unread: true };
  return (now: number, connections: string[], wanted = true) => {
    if (wanted && connections.length && now - last >= reread) {
      last = now;
      void read(now, now + prepLead + 2 * reread).then((found) => {
        google = found;
      });
    }
    return {
      prep: google.events
        .flatMap(readGoogleEvent)
        .filter((event) => connections.includes(event.connection!)),
      meetings: meetings(google, connections),
    };
  };
}
