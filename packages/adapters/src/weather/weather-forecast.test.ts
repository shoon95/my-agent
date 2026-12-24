import { createStreamingRedactor, toolResultTaintsRun } from "@rakazo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shareLocation } from "../personal-calendar/run-mac-app-tool.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { locationInputRefusal } from "../runs/turn/tool-refusal.js";
import { partitionTools } from "../tools/builtin-tool-bridge.js";
import type { Answer, Call } from "../transit/transit.test-support.js";
import { fakeTransitService, later, runTools } from "../transit/transit.test-support.js";
import {
  CHOOSE_PLACE,
  NO_POSITION,
  NO_SUCH_PLACE,
  OWNERS_POSITION,
  PLACE_ELSEWHERE,
  USE_HERE,
  WEATHER_ARGS_ERROR,
  WEATHER_OFF,
  WEATHER_SOURCE,
} from "./weather.prompt.js";
import { weatherTools } from "./weather.tool-definition.js";
import { createWeather } from "./weather-factory.js";
import { weatherToolHandlers } from "./weather-tools.js";

// 시계는 2026-12-23 19:40(서울)에서 시작한다.
const service = fakeTransitService();
const ask = (calls: Call[], options = {}) =>
  runTools(calls, { env: { WEATHER_PROVIDER: "open-meteo" }, ...options });
const weather = (args: Record<string, unknown>): Call => ["weather_forecast", args];
const seoul = weather({ place: "Seoul" });

const spot = (name: string, more = {}) => ({
  name,
  latitude: 37.566,
  longitude: 126.9784,
  country_code: "KR",
  country: "South Korea",
  ...more,
});
const metropolis = spot("Gwangju", {
  latitude: 35.15472,
  longitude: 126.91556,
  population: 1401235,
  admin1: "Gwangju",
});
const inGyeonggi = spot("Gwangju", {
  latitude: 37.41,
  longitude: 127.25722,
  population: 81780,
  admin1: "Gyeonggi-do",
  admin2: "Gwangju-si",
});
const village = spot("Gwangju", { admin1: "Jeollabuk-do" });
const dam = spot("Gwangju Dam", { admin1: "Jeollanam-do" });

const json = (body: object) => ({ body: JSON.stringify(body) });
const found = (...results: object[]) =>
  json({ generationtime_ms: 0.1, ...(results.length && { results }) });

const date = (day: number) => new Date(Date.UTC(2026, 11, 23 + day)).toISOString().slice(0, 10);
const days = Array.from({ length: 14 }, (_, day) => date(day));
const times = days.flatMap((day) =>
  Array.from({ length: 24 }, (_, hour) => `${day}T${String(hour).padStart(2, "0")}:00`),
);
/** `n`번째 줄의 값이 모두 다른 예보. 어느 칸을 어디에 옮겼는지 값으로 알 수 있다. */
const column = (rows: string[], start: number) => rows.map((_, index) => start + index / 10);
const forecast = (more: { daily?: object; hourly?: object } = {}) => ({
  utc_offset_seconds: 32400,
  timezone: "Asia/Seoul",
  daily: {
    time: days,
    weather_code: days.map(() => 61),
    temperature_2m_min: column(days, -5),
    temperature_2m_max: column(days, 5),
    precipitation_probability_max: column(days, 70),
    precipitation_sum: column(days, 12),
    snowfall_sum: column(days, 0),
    wind_speed_10m_max: column(days, 8),
    ...more.daily,
  },
  hourly: {
    time: times,
    weather_code: times.map(() => 3),
    temperature_2m: column(times, -20),
    precipitation_probability: column(times, 40),
    precipitation: column(times, 100),
    snowfall: column(times, 200),
    wind_speed_10m: column(times, 300),
    ...more.hourly,
  },
});

/** 지명에는 `places`로, 예보에는 `sky`로 답한다. `sky`가 null이면 연결을 끊는다. */
const answers = (places: Answer, sky: Answer | null = json(forecast())) => {
  service.answer = ({ host }) => (host.startsWith("geocoding") ? places : (sky ?? undefined));
};
const askedOf = (host: string) => service.asked.filter((url) => url.host === host);
const forecastsAsked = () => askedOf("api.open-meteo.com");

beforeEach(() => answers(found(spot("Seoul", { population: 10349312 }))));

describe("도구를 주는 조건", () => {
  it("따로 끄지 않은 서버에서 보인다", async () => {
    expect((await ask([], { env: { WEATHER_PROVIDER: "" } })).tools).toContain("weather_forecast");
    const off = await ask([seoul], { env: { WEATHER_PROVIDER: "disabled" } });
    expect(off.tools).not.toContain("weather_forecast");
    expect(off.results).toEqual([{ error: WEATHER_OFF }]);
    expect(service.asked).toEqual([]);
    expect(() => createWeather({ WEATHER_PROVIDER: "other" })).toThrow("Unknown weather provider");
  });

  it("도구를 찾는 목록에는 날씨 묶음으로 나온다", () => {
    const { listed } = partitionTools(weatherTools);
    expect(listed[0]!.description).toContain("weather:\n  weather_forecast");
  });

  it("바깥 글을 읽은 실행으로 표시한다", () => {
    expect(toolResultTaintsRun("weather_forecast")).toBe(true);
  });

  it("곳을 하나로 정하지 않았거나 한글로 적은 이름은 보내지 않는다", async () => {
    const wrong = [
      {},
      { here: false },
      { place: "Seoul", here: true },
      { latitude: 37.5 },
      { place: "Seoul", longitude: 127 },
      { latitude: 91, longitude: 0 },
      { place: "광주" },
      { place: "Seoul 광주" },
      { place: "35.12, 129.05" },
      { place: "Seoul", days: 14 },
      { place: "Seoul", days: 0 },
    ];
    const { results } = await ask(wrong.map(weather));
    expect(results).toEqual(wrong.map(() => ({ error: WEATHER_ARGS_ERROR })));
    expect(service.asked).toEqual([]);
  });
});

describe("예보", () => {
  it("받은 숫자를 그대로, 출처와 읽은 시각을 붙여 오늘과 내일을 준다", async () => {
    const { results } = await ask([seoul]);
    const [answer] = results as unknown as [{ hours: { time: string }[] }];
    const { hours, ...rest } = answer;
    expect(rest).toEqual({
      source: WEATHER_SOURCE,
      place: "Seoul, South Korea",
      time_zone: "Asia/Seoul",
      forecast_read_at: "2026-12-23T19:40",
      days: [
        {
          date: "2026-12-23",
          wmo_code: 61,
          low_c: -5,
          high_c: 5,
          precipitation_chance_percent: 70,
          precipitation_mm: 12,
          snowfall_cm: 0,
          strongest_wind_m_s: 8,
        },
        {
          date: "2026-12-24",
          wmo_code: 61,
          low_c: -4.9,
          high_c: 5.1,
          precipitation_chance_percent: 70.1,
          precipitation_mm: 12.1,
          snowfall_cm: 0.1,
          strongest_wind_m_s: 8.1,
        },
      ],
    });
    expect(WEATHER_SOURCE).toContain("(https://open-meteo.com/)");
    // 지금 시각 다음부터 내일 밤 12시까지.
    expect(hours).toHaveLength(29);
    expect(hours[0]).toEqual({
      time: "2026-12-23T20:00",
      wmo_code: 3,
      temperature_c: -18,
      precipitation_chance_percent: 42,
      precipitation_mm: 102,
      snowfall_cm: 202,
      wind_m_s: 302,
    });
    expect(hours.at(-1)!.time).toBe("2026-12-25T00:00");
  });

  it("보내는 것은 지명과 약 1km로 줄인 좌표뿐이고, 풍속은 초속으로 받는다", async () => {
    await ask([seoul]);
    const [places, sky] = service.asked;
    expect(places!.search).toBe("?name=Seoul&count=100");
    expect(Object.fromEntries(sky!.searchParams)).toMatchObject({
      latitude: "37.57",
      longitude: "126.98",
      timezone: "auto",
      wind_speed_unit: "ms",
    });
  });

  it("며칠을 묻든 같은 곳은 15분 동안 다시 묻지 않고, 읽은 시각은 처음 그대로다", async () => {
    const { results } = await ask([seoul, weather({ place: "Seoul", days: 13 })], {
      between: () => later(14 * 60),
    });
    expect(results.map((each) => (each as { days?: [] }).days?.length)).toEqual([2, 13]);
    expect(results[1]).toMatchObject({ forecast_read_at: "2026-12-23T19:40" });
    expect((results[1] as { hours?: [] }).hours).toHaveLength(29);
    expect(forecastsAsked()).toHaveLength(1);
    const later15 = () => later(15 * 60);
    await ask([seoul, seoul], { between: later15 });
    expect(forecastsAsked()).toHaveLength(3);
  });

  it("담아 둔 예보를 자정 뒤에 쓰면 새 오늘부터 준다", async () => {
    vi.setSystemTime(new Date("2026-12-23T23:55:00+09:00"));
    const longest = weather({ place: "Seoul", days: 13 });
    const { results } = await ask([seoul, longest], { between: () => later(600) });
    expect(results[1]).toMatchObject({
      days: days.slice(1).map((day) => ({ date: day })),
      hours: expect.arrayContaining([expect.objectContaining({ time: "2026-12-26T00:00" })]),
    });
    expect(forecastsAsked()).toHaveLength(1);
  });

  it("비어 온 값은 0이라 하지 않고 뺀다", async () => {
    const empty = { precipitation_probability_max: days.map(() => null) };
    answers(found(spot("Seoul")), json(forecast({ daily: empty })));
    const { results } = await ask([seoul]);
    const [day] = (results[0] as unknown as { days: object[] }).days;
    expect(day).toMatchObject({ precipitation_mm: 12 });
    expect(day).not.toHaveProperty("precipitation_chance_percent");
  });
});

describe("장소 고르기", () => {
  const gwangju = ["Gwangju, South Korea", "Gwangju, Gwangju-si, Gyeonggi-do, South Korea"];

  it("이름이 같은 도시가 여럿이면 예보 없이 되묻게 하고, 고른 줄을 그대로 받는다", async () => {
    answers(found(metropolis, inGyeonggi, village, dam));
    const calls = ["Gwangju", ...gwangju, "Gwangju, Gyeonggi"].map((place) => weather({ place }));
    const { results } = await ask(calls);
    expect(results[0]).toEqual({ places: gwangju, note: CHOOSE_PLACE });
    expect(results.slice(1)).toMatchObject(
      [gwangju[0], gwangju[1], gwangju[1]].map((place) => ({ place })),
    );
    // 처음부터 나라까지 적어 물었을 수 있어, 그 나라의 다른 광주도 이름을 알린다.
    expect(results[1]).toMatchObject({
      other_places: [gwangju[1], "Gwangju, Jeollabuk-do, South Korea"],
    });
    expect(forecastsAsked().map(({ searchParams }) => searchParams.get("latitude"))).toEqual([
      "35.15",
      "37.41",
    ]);
  });

  it("아주 작은 곳은 되묻지 않고 이름만 붙인다", async () => {
    answers(found(metropolis, village, dam));
    const { results } = await ask([weather({ place: "gwangju" })]);
    expect(results).toMatchObject([
      { place: gwangju[0], other_places: ["Gwangju, Jeollabuk-do, South Korea"] },
    ]);
  });

  it("이름이 똑같은 곳이 작은 마을뿐이면 큰 도시와 함께 되묻는다", async () => {
    answers(
      found(spot("Jeju City", { population: 408364 }), spot("Jeju", { admin1: "Jeollabuk-do" })),
    );
    const { results } = await ask([weather({ place: "Jeju" })]);
    expect(results).toEqual([
      { places: ["Jeju City, South Korea", "Jeju, Jeollabuk-do, South Korea"], note: CHOOSE_PLACE },
    ]);
  });

  it("말한 지역에 없으면 다른 지역의 예보를 주지 않는다", async () => {
    answers(found(metropolis));
    const { results } = await ask([
      weather({ place: "Gwangju, Japan" }),
      weather({ place: "Gwangju, KR" }),
    ]);
    expect(results[0]).toEqual({ places: [gwangju[0]], note: PLACE_ELSEWHERE });
    expect(results[1]).toMatchObject({ place: gwangju[0] });
  });

  it("후보가 많으면 열 곳만 보이고 나머지 수를 알린다", async () => {
    answers(found(...days.map((admin1) => spot("Springfield", { admin1 }))));
    const { results } = await ask([weather({ place: "Springfield" })]);
    expect(results).toMatchObject([{ places: { length: 10 }, more_places: 4 }]);
  });

  it("없는 지명은 없다고 한다", async () => {
    answers(found());
    expect((await ask([weather({ place: "Nowhereville" })])).results).toEqual([
      { note: NO_SUCH_PLACE },
    ]);
    expect(forecastsAsked()).toEqual([]);
  });
});

describe("지금 있는 곳", () => {
  /** 폰이 위치를 알려 준 뒤의 실행. */
  const located = () => {
    const reply = { redactor: createStreamingRedactor([]), pendingProgress: "" };
    const ctx = {
      providers: { weather: createWeather({}) },
      context: { signal: new AbortController().signal },
      state: { reply } as Partial<RunContext["state"]>,
      secrets: [],
    } as unknown as RunContext;
    const fix = { latitude: 35.12345, longitude: 129.04567, capturedAt: "2026-12-23T10:40:00Z" };
    const answer = shareLocation(ctx, fix);
    const call = (args: object) =>
      weatherToolHandlers.weather_forecast!(ctx, {
        args,
        finish: async (r: unknown) => r,
      } as never);
    return { ctx, answer, call };
  };

  it("폰이 알려 준 위치를 코드가 줄여 보내고, 결과에는 좌표를 적지 않는다", async () => {
    const answer = await located().call({ here: true });
    expect(answer).toMatchObject({ place: OWNERS_POSITION, days: { length: 2 } });
    const [{ searchParams }] = forecastsAsked() as [URL];
    expect([searchParams.get("latitude"), searchParams.get("longitude")]).toEqual([
      "35.12",
      "129.05",
    ]);
    expect(JSON.stringify(answer)).not.toMatch(/35\.12|129\.0/);
  });

  it("그 위치의 예보는 담아 두지 않는다", async () => {
    const { call } = located();
    await call({ here: true });
    await call({ here: true });
    expect(forecastsAsked()).toHaveLength(2);
  });

  it("모델이 옮겨 적은 좌표는 그대로든 반올림했든 보내지 않는다", async () => {
    const { ctx, answer, call } = located();
    const copied = { latitude: Number(answer.latitude), longitude: Number(answer.longitude) };
    // 실행기는 도구를 부르기 전에 이 검사를 한다.
    expect(locationInputRefusal(ctx, copied)).toEqual({
      error: expect.stringContaining("one-time location"),
    });
    expect(await call({ latitude: 35.12, longitude: 129.05 })).toEqual({ error: USE_HERE });
    expect(await call({ place: "35.12N 129.05E" })).toEqual({ error: USE_HERE });
    expect(service.asked).toEqual([]);
  });

  it("위치를 읽지 않은 실행은 먼저 읽게 하고, 사용자가 말한 좌표는 받는다", async () => {
    const spoken = weather({ latitude: -33.8688, longitude: 151.2093 });
    const { results } = await ask([weather({ here: true }), spoken]);
    expect(results).toMatchObject([{ error: NO_POSITION }, { days: { length: 2 } }]);
    expect(forecastsAsked()[0]!.searchParams.get("latitude")).toBe("-33.87");
  });
});

const unread = /could not be read just now/;
const failures: [string, Answer, RegExp][] = [
  ["연결이 끊김", undefined, unread],
  ["HTTP 500", { status: 500, body: "" }, unread],
  ["HTTP 400", { status: 400, body: '{"error":true,"reason":"no"}' }, unread],
  ["HTTP 429", { status: 429, body: "" }, /do not call again in this turn/],
  ["HTTP 403", { status: 403, body: "" }, unread],
  ["깨진 응답", { body: "{" }, unread],
  ["다른 모양", json({ message: "maintenance" }), unread],
];
it.each([
  ...failures,
  ["읽을 줄이 없음", json({ generationtime_ms: 1, results: [{ name: "Seoul" }] }), unread],
] as typeof failures)("지명, %s: 없는 곳이라 하지 않고 못 받았다고 한다", async (_, given, why) => {
  answers(given);
  const { results, logs } = await ask([weather({ place: "Bluewhale" })]);
  expect(results).toEqual([{ error: expect.stringMatching(why) }]);
  expect(logs).toContain("lookup.failed");
  expect(logs).not.toContain("Bluewhale");
});
it.each([
  ...failures,
  ["칸이 없음", json(forecast({ daily: { precipitation_sum: undefined } })), unread],
  ["줄 수가 다름", json(forecast({ hourly: { snowfall: [0] } })), unread],
  ["숫자가 아닌 값", json(forecast({ hourly: { precipitation: times.map(String) } })), unread],
  ["다른 시각 모양", json(forecast({ daily: { time: days.map(() => "Dec 23") } })), unread],
  ["없는 달", json(forecast({ daily: { time: days.map(() => "2026-13-01") } })), unread],
  ["없는 날짜", json(forecast({ daily: { time: days.map(() => "2027-02-30") } })), unread],
  ["빈 예보", json({ ...forecast(), daily: { time: [] } }), unread],
  ["지난 예보", json(forecast({ daily: { time: days.map(() => "2026-12-01") } })), unread],
] as typeof failures)("예보, %s: 까닭만 알리고 숫자를 주지 않는다", async (_, given, why) => {
  answers(found(spot("Seoul")), given ?? null);
  expect((await ask([seoul])).results).toEqual([{ error: expect.stringMatching(why) }]);
});
