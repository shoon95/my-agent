import { isRecord, localDayOfIso, sliceWellFormed } from "@rakazo/core";
import { LookupError, LookupRequests } from "../../../transit/transit-requests.js";

const PLACES_API = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_API = "https://api.open-meteo.com/v1/forecast";
/** 지명과 좌표는 하루 안에 거의 바뀌지 않는다. */
const PLACES_KEPT_MS = 6 * 60 * 60 * 1000;
const FORECAST_KEPT_MS = 15 * 60 * 1000;
/** 며칠을 묻든 똑같이 받아 두면 같은 곳을 다시 묻지 않는다. 2주를 넘으면 서비스가 여러 번으로 센다. */
const FORECAST_DAYS = 14;
const MAX_NAME = 60;

export type Place = {
  name: string;
  /** 시·군·구, 시·도, 나라. 좁은 곳부터. */
  regions: string[];
  countryCode: string;
  population: number;
  latitude: number;
  longitude: number;
};

/** 결과에 쓰는 이름과 그 값을 담은 서비스의 칸. */
const DAY_FIELDS = {
  wmo_code: "weather_code",
  low_c: "temperature_2m_min",
  high_c: "temperature_2m_max",
  precipitation_chance_percent: "precipitation_probability_max",
  precipitation_mm: "precipitation_sum",
  snowfall_cm: "snowfall_sum",
  strongest_wind_m_s: "wind_speed_10m_max",
};
const HOUR_FIELDS = {
  wmo_code: "weather_code",
  temperature_c: "temperature_2m",
  precipitation_chance_percent: "precipitation_probability",
  precipitation_mm: "precipitation",
  snowfall_cm: "snowfall",
  wind_m_s: "wind_speed_10m",
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

type Row = { at: string } & Record<string, string | number>;
export type Forecast = {
  timeZone: string;
  offsetMs: number;
  readAt: number;
  days: Row[];
  hours: Row[];
};

const text = (value: unknown) =>
  typeof value === "string" ? sliceWellFormed(value.trim(), MAX_NAME) : "";

function readPlaces(body: string): Place[] {
  const answer: unknown = JSON.parse(body);
  // 찾은 곳이 없으면 results 없이 걸린 시간만 온다. 그것도 없으면 응답 모양이 달라진 것이다.
  if (!isRecord(answer) || typeof answer.generationtime_ms !== "number")
    throw new LookupError("unavailable", "unknown_shape");
  if (answer.results === undefined) return [];
  const rows = Array.isArray(answer.results) ? answer.results.filter(isRecord) : [];
  const places = rows.flatMap((row) => {
    const { latitude, longitude, population } = row;
    const name = text(row.name);
    if (!name || typeof latitude !== "number" || typeof longitude !== "number") return [];
    return {
      name,
      regions: [row.admin3, row.admin2, row.admin1, row.country].map(text).filter(Boolean),
      countryCode: text(row.country_code),
      population: typeof population === "number" ? population : 0,
      latitude,
      longitude,
    };
  });
  if (!places.length) throw new LookupError("unavailable", "no_rows");
  return places;
}

/** 칸마다 나란히 온 값을 시각별로 묶는다. 비어 온 값은 빼고, 칸이 없거나 모양이 다르면 읽지 않는다. */
function readRows(table: unknown, fields: Record<string, string>, time: RegExp): Row[] {
  const columns = isRecord(table) ? table : {};
  const times: unknown[] = Array.isArray(columns.time) ? columns.time : [];
  const values = Object.entries(fields).map(([name, key]) => ({ name, column: columns[key] }));
  const rows = times.flatMap((at, index) => {
    if (typeof at !== "string" || !time.test(at) || !localDayOfIso(at)) return [];
    const row: Row = { at };
    for (const { name, column } of values) {
      const value: unknown = Array.isArray(column) ? column[index] : undefined;
      if (typeof value === "number") row[name] = value;
      else if (value !== null) return [];
    }
    return [row];
  });
  if (!rows.length || rows.length !== times.length)
    throw new LookupError("unavailable", "unknown_shape");
  return rows;
}

function readForecast(body: string): Forecast {
  const answer: unknown = JSON.parse(body);
  if (!isRecord(answer) || typeof answer.utc_offset_seconds !== "number")
    throw new LookupError("unavailable", "unknown_shape");
  return {
    timeZone: text(answer.timezone),
    offsetMs: answer.utc_offset_seconds * 1000,
    readAt: Date.now(),
    days: readRows(answer.daily, DAY_FIELDS, DAY),
    hours: readRows(answer.hourly, HOUR_FIELDS, HOUR),
  };
}

/** 키 없이 쓰는 공개 예보. 무료 주소는 비상업 용도로만 쓸 수 있다: https://open-meteo.com/en/terms */
export class OpenMeteo {
  private readonly requests = new LookupRequests("weather");

  findPlaces(name: string, signal: AbortSignal): Promise<Place[]> {
    return this.get(PLACES_API, { name, count: "100" }, PLACES_KEPT_MS, readPlaces, signal);
  }

  /** 좌표는 약 1km 단위로 줄여 보낸다. 사람이 있는 곳이면 `keepMs`를 0으로 해 메모리에도 남기지 않는다. */
  forecast(
    { latitude, longitude }: { latitude: number; longitude: number },
    signal: AbortSignal,
    keepMs = FORECAST_KEPT_MS,
  ): Promise<Forecast> {
    const query = {
      latitude: latitude.toFixed(2),
      longitude: longitude.toFixed(2),
      daily: Object.values(DAY_FIELDS).join(),
      hourly: Object.values(HOUR_FIELDS).join(),
      forecast_days: String(FORECAST_DAYS),
      timezone: "auto",
      wind_speed_unit: "ms",
    };
    return this.get(FORECAST_API, query, keepMs, readForecast, signal);
  }

  private get<T>(
    api: string,
    query: Record<string, string>,
    keepMs: number,
    read: (body: string) => T,
    signal: AbortSignal,
  ) {
    const url = new URL(api);
    url.search = new URLSearchParams(query).toString();
    return this.requests.get(url, keepMs, read, signal);
  }
}
