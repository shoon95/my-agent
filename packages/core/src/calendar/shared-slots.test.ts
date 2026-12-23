import { describe, expect, it, vi } from "vitest";
import type { CalendarBusy } from "./shared-slots.js";
import {
  canAskForDays,
  pickSlots,
  requestedDays,
  roomToMeet,
  sharedStarts,
} from "./shared-slots.js";

const HOUR = 3_600_000;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const longAgo = new Date(0);
const iso = (starts: readonly number[]) => starts.map((start) => new Date(start).toISOString());
const busy = (startsAt: string, endsAt: string | null = null, allDay = false): CalendarBusy => ({
  startsAt: new Date(startsAt),
  endsAt: endsAt === null ? null : new Date(endsAt),
  allDay,
});
const hours = (timeZone: string, from = 0, to = 24, days = ALL_DAYS) => ({
  days,
  startMinute: from * 60,
  endMinute: to * 60,
  timeZone,
});
type Person = { hours: ReturnType<typeof hours>; busy: CalendarBusy[] };
const free = (timeZone: string, from?: number, to?: number, days?: number[]): Person => ({
  hours: hours(timeZone, from, to, days),
  busy: [],
});

/** 서울의 2027-03-10(수) 하루에서 한 사람은 늘 비어 있고 다른 사람은 9~12시만 보일 때. */
function seoulMorning(entries: CalendarBusy[], minutes = 60, now = longAgo) {
  const mine = { hours: hours("Asia/Seoul", 9, 12), busy: entries };
  const people = [mine, free("Asia/Seoul")];
  const days = requestedDays("2027-03-10", 1, "Asia/Seoul");
  const [day] = sharedStarts({ days, minutes, now, people });
  return day!.map((start) => new Date(start + 9 * HOUR).toISOString().slice(11, 16));
}

describe("sharedStarts", () => {
  it("keeps the whole meeting inside the hours and clear of every entry", () => {
    expect(seoulMorning([])).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00"]);
    expect(seoulMorning([], 120)).toEqual(["09:00", "09:30", "10:00"]);
    // 끝난 시각과 시작 시각이 맞닿는 것은 겹친 것이 아니다.
    const ten = busy("2027-03-10T10:00+09:00", "2027-03-10T10:30+09:00");
    expect(seoulMorning([ten])).toEqual(["09:00", "10:30", "11:00"]);
    expect(
      seoulMorning([ten, ten, busy("2027-03-10T10:10+09:00", "2027-03-10T11:00+09:00")]),
    ).toEqual(["09:00", "11:00"]);
  });

  it("reads an entry without a later end as one hour", () => {
    const at = "2027-03-10T10:00+09:00";
    expect(seoulMorning([busy(at)])).toEqual(["09:00", "11:00"]);
    expect(seoulMorning([busy(at, at)])).toEqual(["09:00", "11:00"]);
  });

  it("covers the days an all-day entry touches where the person is", () => {
    const wholeDay = [
      // 앱이 넣은 것(기기의 0시부터)과 UTC 0시로 들어온 것.
      busy("2027-03-10T00:00+09:00", null, true),
      busy("2027-03-10T00:00Z", null, true),
      busy("2027-03-08T00:00+09:00", "2027-03-11T00:00+09:00", true),
    ];
    for (const entry of wholeDay) expect(seoulMorning([entry])).toEqual([]);
    const around = [
      busy("2027-03-09T00:00+09:00", "2027-03-10T00:00+09:00", true),
      busy("2027-03-11T00:00+09:00", null, true),
    ];
    expect(seoulMorning(around)).toHaveLength(5);
  });

  it("covers every day of an all-day entry that runs from one clock change past the next", () => {
    const zone = "America/New_York";
    const starts = (day: string, startsAt: string, endsAt: string) =>
      sharedStarts({
        days: requestedDays(day, 1, zone),
        minutes: 60,
        now: longAgo,
        people: [{ hours: hours(zone), busy: [busy(startsAt, endsAt, true)] }],
      });
    // 시계가 바뀐 바로 다음 날 시작하거나, 바뀌기 바로 전날 끝난다.
    expect(starts("2027-03-15", "2027-03-15T04:00Z", "2027-11-20T05:00Z")).toEqual([[]]);
    expect(starts("2027-03-13", "2026-07-01T04:00Z", "2027-03-14T05:00Z")).toEqual([[]]);
  });

  it("follows an entry past midnight and one that spans every requested day", () => {
    const overnight = busy("2027-03-09T23:00+09:00", "2027-03-10T10:15+09:00");
    expect(seoulMorning([overnight])).toEqual(["10:30", "11:00"]);
    expect(seoulMorning([busy("2027-03-01T00:00Z", "2027-04-01T00:00Z")])).toEqual([]);
  });

  it("offers only times still ahead", () => {
    expect(seoulMorning([], 60, new Date("2027-03-10T10:00+09:00"))).toEqual(["10:30", "11:00"]);
  });

  it("matches hours kept in two time zones, and weekdays where each person is", () => {
    const days = requestedDays("2027-03-10", 2, "Asia/Seoul");
    // 뉴욕의 화요일 19~21시는 서울의 수요일 9~11시다.
    const people = [free("Asia/Seoul", 9, 18), free("America/New_York", 19, 21, [2])];
    expect(sharedStarts({ days, minutes: 60, now: longAgo, people }).map(iso)).toEqual([
      ["2027-03-10T00:00:00.000Z", "2027-03-10T00:30:00.000Z", "2027-03-10T01:00:00.000Z"],
      [],
    ]);
  });

  it("lets a meeting cross midnight only when both days are requested and open", () => {
    const people = [free("UTC"), free("UTC")];
    const starts = (count: number) =>
      sharedStarts({
        days: requestedDays("2027-03-10", count, "UTC"),
        minutes: 60,
        now: longAgo,
        people,
      });
    expect(iso(starts(1)[0]!.slice(-1))).toEqual(["2027-03-10T23:00:00.000Z"]);
    expect(iso(starts(2)[0]!.slice(-1))).toEqual(["2027-03-10T23:30:00.000Z"]);
  });

  it("works out a midnight once, however many all-day entries share it", () => {
    const zoneReads = vi.spyOn(Intl, "DateTimeFormat");
    const [none, one, two] = [0, 1, 2].map((count) => {
      zoneReads.mockClear();
      expect(seoulMorning(Array(count).fill(busy("2027-03-11T03:00Z", null, true)))).toHaveLength(
        5,
      );
      return zoneReads.mock.calls.length;
    }) as [number, number, number];
    zoneReads.mockRestore();
    // 자정은 첫 일정만 구한다. 둘째는 어느 날인지만 묻는다.
    expect(two - one).toBeGreaterThan(0);
    expect(two - one).toBeLessThan(one - none);
  });

  it("knows days of 23 and 25 hours, and midnights a clock change moves", () => {
    const length = (day: string, zone: string) => {
      const [[from, to]] = requestedDays(day, 1, zone) as [[number, number]];
      return (to - from) / HOUR;
    };
    expect(length("2027-03-14", "America/New_York")).toBe(23);
    expect(length("2027-11-07", "America/New_York")).toBe(25);
    expect(length("2027-03-28", "Europe/Berlin")).toBe(23);
    expect(length("2027-10-31", "Europe/Berlin")).toBe(25);
    expect(length("2027-04-04", "Australia/Lord_Howe")).toBe(24.5);
    expect(length("2028-03-12", "America/Havana")).toBe(23);
    expect(iso(requestedDays("2028-03-12", 1, "America/Havana")[0]!)).toEqual([
      "2028-03-12T05:00:00.000Z",
      "2028-03-13T04:00:00.000Z",
    ]);
  });
});

/** 분마다 Intl에 벽시계를 묻는, 느리지만 단순한 답. 위의 계산과 함께 쓰는 코드가 없다. */
function wallReader(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const seen = new Map<number, { date: string; minute: number }>();
  return (instant: number) => {
    let wall = seen.get(instant);
    if (!wall) {
      const [date, time] = format.format(instant).split(", ") as [string, string];
      const [hour, minute] = time.split(":").map(Number) as [number, number];
      wall = { date, minute: hour * 60 + minute };
      seen.set(instant, wall);
    }
    return wall;
  };
}

describe("sharedStarts against a minute-by-minute count", () => {
  const readers = new Map<string, ReturnType<typeof wallReader>>();
  const read = (zone: string, instant: number) => {
    if (!readers.has(zone)) readers.set(zone, wallReader(zone));
    return readers.get(zone)!(instant);
  };
  const openAt = ({ hours: open, busy: entries }: Person, instant: number) => {
    const wall = read(open.timeZone, instant);
    const weekday = new Date(`${wall.date}T00:00Z`).getUTCDay();
    if (!open.days.includes(weekday)) return false;
    if (wall.minute < open.startMinute || wall.minute >= open.endMinute) return false;
    return !entries.some(({ startsAt, endsAt, allDay }) => {
      const start = startsAt.getTime();
      const end = endsAt && endsAt > startsAt ? endsAt.getTime() : null;
      if (!allDay) return start <= instant && instant < (end ?? start + HOUR);
      const last = read(open.timeZone, end === null ? start : end - 1).date;
      return read(open.timeZone, start).date <= wall.date && wall.date <= last;
    });
  };

  // 앞의 것이 부탁한 사람이다. 날은 시계가 바뀌는 날의 앞뒤를 지난다.
  it.each([
    ["2027-03-13", "America/New_York", "Asia/Seoul"],
    ["2027-11-06", "America/New_York", "Europe/Berlin"],
    ["2027-03-27", "Europe/Berlin", "America/New_York"],
    ["2027-10-30", "Asia/Seoul", "Europe/Berlin"],
    ["2027-04-03", "Australia/Lord_Howe", "Asia/Seoul"],
    ["2027-10-02", "Asia/Kolkata", "Australia/Lord_Howe"],
    ["2028-03-11", "America/Havana", "America/New_York"],
    ["2027-11-06", "Asia/Seoul", "America/Havana"],
    ["2027-09-25", "Pacific/Chatham", "Asia/Kathmandu"],
    ["2027-04-29", "Africa/Cairo", "Asia/Seoul"],
  ])("from %s for %s and %s", (fromDay, mine, theirs) => {
    let seed = Date.parse(fromDay) / 86_400_000;
    const random = (n: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % n;
    };
    const requested = [0, 1, 2].map((day) =>
      new Date(Date.parse(fromDay) + day * 24 * HOUR).toISOString().slice(0, 10),
    );
    const near = Date.parse(fromDay) - 24 * HOUR;
    const instants = Array.from({ length: 5 * 24 * 60 }, (_, minute) => near + minute * 60_000);
    const entry = (): CalendarBusy => {
      const start = near + random(5 * 24 * 4) * 15 * 60_000;
      const end = [null, start, start + random(40) * 15 * 60_000, start + random(60) * HOUR];
      const endsAt = end[random(4)] ?? null;
      const allDay = random(5) === 0;
      return {
        startsAt: new Date(start),
        endsAt: endsAt === null ? null : new Date(endsAt),
        allDay,
      };
    };
    const person = (timeZone: string): Person => {
      const startMinute = random(2) ? 0 : random(12 * 60);
      const endMinute = random(2) ? 1440 : startMinute + 60 + random(1440 - startMinute - 60);
      const days = ALL_DAYS.filter(() => random(6) > 0);
      return {
        hours: { days, startMinute, endMinute, timeZone },
        busy: Array.from({ length: random(9) }, entry),
      };
    };
    let found = 0;
    for (let round = 0; round < 40; round++) {
      const people = [person(mine), person(theirs)];
      const minutes = [30, 60, 90, 120][random(4)]!;
      const now = near + random(48) * HOUR;
      const usable = new Set(
        instants.filter(
          (instant) =>
            requested.includes(read(mine, instant).date) &&
            people.every((who) => openAt(who, instant)),
        ),
      );
      const expected = [...usable].filter(
        (start) =>
          start > now &&
          read(mine, start).minute % 30 === 0 &&
          Array.from({ length: minutes }, (_, at) => start + at * 60_000).every((at) =>
            usable.has(at),
          ),
      );
      const days = requestedDays(fromDay, requested.length, mine);
      const actual = sharedStarts({ days, minutes, now: new Date(now), people });
      expect(iso(actual.flat()), JSON.stringify({ round, minutes, people })).toEqual(iso(expected));
      actual.forEach((day, index) => {
        for (const start of day) expect(read(mine, start).date).toBe(requested[index]);
      });
      found += expected.length;
    }
    expect(found).toBeGreaterThan(100);
  });
});

describe("canAskForDays", () => {
  it("takes days from today in the zone to 30 days ahead", () => {
    // 서울은 3월 10일이고 뉴욕은 아직 9일이다.
    const now = new Date("2027-03-10T00:30+09:00");
    const ask = (fromDay: string, days: number, zone = "Asia/Seoul") =>
      canAskForDays({ fromDay, days }, zone, now);
    expect([ask("2027-03-09", 1), ask("2027-03-09", 1, "America/New_York")]).toEqual([false, true]);
    expect([ask("2027-03-10", 14), ask("2027-04-09", 1)]).toEqual([true, true]);
    expect([ask("2027-04-10", 1), ask("2027-04-01", 10)]).toEqual([false, false]);
  });
});

describe("roomToMeet", () => {
  it("counts the starts the server would find in an empty calendar", () => {
    const room = (days: number, minutes: 30 | 60, from: number, to: number, on = ALL_DAYS) =>
      roomToMeet(
        { fromDay: "2027-03-10", days, minutes },
        hours("Asia/Seoul", from, to, on),
        new Date("2027-03-10T12:30+09:00"),
      );
    // 하루에 9~18시, 한 시간이면 시작이 17개다. 오늘은 13:00부터 9개가 남았다.
    expect([room(1, 60, 9, 18), room(2, 60, 9, 18)]).toEqual(["few", "few"]);
    expect([room(3, 60, 9, 18), room(2, 30, 9, 18)]).toEqual(["enough", "enough"]);
    // 날이 많아도 시간이 짧으면 드러난다.
    expect(room(14, 60, 18, 19)).toBe("few");
    // 보여도 되는 요일이 아니거나, 오늘 시간이 다 지났거나, 마지막 시작이 바로 지금이다.
    expect([room(1, 60, 9, 18, [0]), room(1, 60, 9, 12)]).toEqual(["none", "none"]);
    expect([room(1, 30, 12, 13), room(1, 30, 12, 13.5)]).toEqual(["none", "few"]);
  });
});

describe("pickSlots", () => {
  const starts = (day: number, ...clock: number[]) =>
    clock.map((hour) => Date.UTC(2027, 2, day) + hour * HOUR);
  const pick = (
    from: number[][],
    options: { shown?: Date[]; random?: (n: number) => number; minutes?: number } = {},
  ) => {
    const slots = pickSlots(from, { minutes: 60, shown: [], random: () => 0, ...options });
    return slots.map((slot) => slot.toISOString().slice(8, 13));
  };

  it("takes one from each of three days, in time order", () => {
    const from = [starts(1, 9, 10), starts(2, 9, 10), [], starts(4, 9, 10), starts(5, 9, 10)];
    expect(pick(from, { random: (n) => n - 1 })).toEqual(["02T10", "04T10", "05T10"]);
    expect(pick(from)).toEqual(["01T09", "02T09", "04T09"]);
  });

  it("fills up from used days without overlapping, and stops when nothing is left", () => {
    expect(pick([starts(1, 9, 9.5, 10, 14)])).toEqual(["01T09", "01T10", "01T14"]);
    expect(pick([starts(1, 9, 9.5)])).toEqual(["01T09"]);
    expect(pick([[], []])).toEqual([]);
  });

  it("never repeats or overlaps what was already shown", () => {
    const from = [starts(1, 9, 10, 11), starts(2, 9)];
    const shown = [new Date(Date.UTC(2027, 2, 1, 10))];
    expect(pick(from, { shown })).toEqual(["01T09", "01T11", "02T09"]);
    expect(pick(from, { shown, minutes: 120 })).toEqual(["02T09"]);
  });
});
