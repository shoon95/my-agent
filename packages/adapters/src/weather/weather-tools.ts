import type { Forecast, Place } from "../providers/weather/open-meteo/open-meteo.js";
import type { ToolHandlers } from "../runs/tools/run-tool-gate.js";
import { LookupError } from "../transit/transit-requests.js";
import {
  CHOOSE_PLACE,
  NO_POSITION,
  NO_SUCH_PLACE,
  OWNERS_POSITION,
  PASSED_POSITION,
  PLACE_ELSEWHERE,
  USE_HERE,
  WEATHER_ARGS_ERROR,
  WEATHER_FAILURES,
  WEATHER_OFF,
  WEATHER_SOURCE,
} from "./weather.prompt.js";
import { weatherForecastArgs } from "./weather.tool-definition.js";

/** 이름이 같은 가장 큰 곳보다 이만큼 작은 곳은 되묻지 않고, 답에 이름만 붙인다. */
const MINOR_PLACE = 0.01;
const MAX_PLACES = 10;
/** 시간별 예보는 오늘과 내일만 준다. */
const HOURLY_DAYS = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

const plain = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
const label = ({ name, regions }: Place) => [...new Set([name, ...regions])].join(", ");
const labels = (places: Place[]) => [...new Set(places.map(label))];

const within = ({ regions, countryCode }: Place, region: string) =>
  region.length <= 2
    ? plain(countryCode) === region
    : regions.some((each) => plain(each).includes(region));

/** 물은 곳 하나를 고르거나, 고를 수 없으면 되물을 후보를 준다. */
function choosePlace(asked: string, found: Place[]) {
  const [name, ...regions] = asked.split(",").map(plain).filter(Boolean);
  const inRegion = found.filter((place) => regions.every((region) => within(place, region)));
  const exact = inRegion.filter((place) => plain(place.name) === name);
  const others = (chosen: Place) =>
    labels(exact)
      .filter((each) => each !== label(chosen))
      .slice(0, MAX_PLACES);
  // 되물은 답은 후보의 줄 그대로 돌아온다. 처음부터 그렇게 물었을 수도 있어 다른 곳의 이름을 붙인다.
  const same = found.find((place) => plain(label(place)) === plain(asked));
  if (same) return { place: same, others: others(same) };
  if (!inRegion.length) return { places: labels(found), note: PLACE_ELSEWHERE };
  const largest = Math.max(...inRegion.map(({ population }) => population));
  const major = inRegion.filter(({ population }) => population >= largest * MINOR_PLACE);
  const majorExact = major.filter((place) => exact.includes(place));
  // 이름이 똑같은 곳이 작은 마을뿐이면, 다른 이름으로 찾은 큰 도시를 말했을 수 있다.
  const choices = majorExact.length ? majorExact : [...major, ...exact];
  if (labels(choices).length > 1) return { places: labels(choices), note: CHOOSE_PLACE };
  const chosen = choices[0]!;
  return { place: chosen, others: others(chosen) };
}

function forecastAnswer(place: string, forecast: Forecast, wanted: number) {
  const clock = (at: number) => new Date(at).toISOString().slice(0, 16);
  const now = clock(Date.now() + forecast.offsetMs);
  // 담아 둔 예보는 자정을 넘겨 쓰일 수 있다.
  const days = forecast.days.filter(({ at }) => at >= now.slice(0, 10)).slice(0, wanted);
  const lastHourly = days[Math.min(wanted, HOURLY_DAYS) - 1];
  if (!lastHourly || days.length < wanted) throw new LookupError("unavailable", "too_few_days");
  const end = clock(Date.parse(lastHourly.at) + DAY_MS);
  return {
    source: WEATHER_SOURCE,
    place,
    time_zone: forecast.timeZone,
    forecast_read_at: clock(forecast.readAt + forecast.offsetMs),
    days: days.map(({ at, ...day }) => ({ date: at, ...day })),
    hours: forecast.hours
      .filter(({ at }) => at > now && at <= end)
      .map(({ at, ...hour }) => ({ time: at, ...hour })),
  };
}

export const weatherToolHandlers: ToolHandlers = {
  async weather_forecast(ctx, call) {
    const { weather } = ctx.providers;
    if (!weather) return call.finish({ error: WEATHER_OFF });
    const input = weatherForecastArgs.safeParse(call.args);
    if (!input.success) return call.finish({ error: WEATHER_ARGS_ERROR });
    const { place: asked, latitude, longitude, days } = input.data;
    const { signal } = ctx.context;
    const { position } = ctx.state;
    try {
      if (asked !== undefined) {
        // 위치를 읽은 실행에서는 좌표가 지명 칸으로도 나가지 않게, 숫자가 든 이름을 받지 않는다.
        if (position && /\p{N}/u.test(asked)) return call.finish({ error: USE_HERE });
        const found = await weather.findPlaces(asked.split(",")[0]!.trim(), signal);
        if (!found.length) return call.finish({ note: NO_SUCH_PLACE });
        const { place, others, places = [], note } = choosePlace(asked, found);
        if (!place) {
          const more_places = places.length - MAX_PLACES;
          const shown = { places: places.slice(0, MAX_PLACES), note };
          return call.finish(more_places > 0 ? { ...shown, more_places } : shown);
        }
        const answer = forecastAnswer(label(place), await weather.forecast(place, signal), days);
        return call.finish(others?.length ? { ...answer, other_places: others } : answer);
      }
      if (latitude !== undefined && longitude !== undefined) {
        // 모델이 반올림한 좌표는 도구 입력을 막는 검사가 알아보지 못한다.
        if (position) return call.finish({ error: USE_HERE });
        const forecast = await weather.forecast({ latitude, longitude }, signal);
        return call.finish(forecastAnswer(PASSED_POSITION, forecast, days));
      }
      if (!position) return call.finish({ error: NO_POSITION });
      const forecast = await weather.forecast(position, signal, 0);
      return call.finish(forecastAnswer(OWNERS_POSITION, forecast, days));
    } catch (error) {
      if (!(error instanceof LookupError)) throw error;
      return call.finish({ error: WEATHER_FAILURES[error.reason] });
    }
  },
};
