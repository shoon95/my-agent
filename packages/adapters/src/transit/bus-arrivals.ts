import type { BusRoute, BusStop, SeoulBus } from "../providers/transit/seoul/seoul-bus.js";
import { reportAge, seoulClock } from "./seoul-fields.js";
import {
  CHOOSE_STOP,
  NO_BUS_INFO,
  NO_BUS_TIMES,
  NO_SUCH_STOP,
  ROUTE_NOT_HERE,
  TOO_MANY_STOPS,
  TRANSIT_SOURCE,
} from "./transit.prompt.js";
import { TransitLookupError } from "./transit-requests.js";

/** 이름이 같은 정류장이 이보다 많으면 하나씩 물어보지 않고 이름을 더 좁혀 달라고 한다. */
const MAX_STOPS_ASKED = 8;
const MAX_STOPS_LISTED = 20;
const MAX_ROUTES = 40;
/** 정류장마다 차례로 묻는 한 질문이 이보다 길어지면 다음 정류장을 묻지 않고 그만둔다. */
const QUESTION_MS = 15_000;
/** 버스가 한두 정류장을 더 갔을 시간. 서비스 문서에는 기준이 없다. */
const OLD_REPORT_SECONDS = 180;

const plain = (value: string) => value.replace(/\s/g, "").toLowerCase();
const unique = (rows: BusRoute[], key: "route" | "toward" | "next_stop", most: number) =>
  [...new Set(rows.flatMap((row) => row[key] ?? []))].slice(0, most);

function busStatus({ reportedAt, ...bus }: BusRoute["buses"][number]) {
  const reported_seconds_ago = reportAge(reportedAt);
  const old_report = (reported_seconds_ago ?? 0) > OLD_REPORT_SECONDS || undefined;
  return { ...bus, reported_seconds_ago, old_report };
}

function stopAnswer({ number, name }: BusStop, serving: BusRoute[]) {
  const routes = serving.slice(0, MAX_ROUTES);
  return {
    source: TRANSIT_SOURCE,
    as_of: seoulClock(Date.now()),
    stop: { number, name: name ?? serving[0]?.stopName },
    routes: routes.map(({ stopName, otherName, buses, ...route }) => ({
      ...route,
      buses: buses.map(busStatus),
    })),
    ...(serving.length > MAX_ROUTES && { more_routes: serving.length - MAX_ROUTES }),
    ...(routes.some(({ buses }) => !buses.length) && { note: NO_BUS_TIMES }),
  };
}

export async function busArrivals(
  bus: SeoulBus,
  { stop, route }: { stop: string; route?: string },
  signal: AbortSignal,
) {
  const started = Date.now();
  const signNumber = stop.replace(/[\s-]/g, "");
  let stops: BusStop[] = [{ number: signNumber }];
  if (!/^\d{5}$/.test(signNumber)) {
    const found = await bus.findStops(stop, signal);
    const exact = found.filter(({ name }) => name && plain(name) === plain(stop));
    stops = exact.length ? exact : found;
  }
  if (!stops.length) return { note: NO_SUCH_STOP };
  if (stops.length > MAX_STOPS_ASKED)
    return { stops: stops.slice(0, MAX_STOPS_LISTED), note: TOO_MANY_STOPS };

  const wanted = route && plain(route).replace(/번?(?:버스)?$/, "");
  const serves = (row: BusRoute) =>
    !wanted || [row.route, row.otherName].some((name) => name && plain(name) === wanted);
  const asked = [];
  // 서비스에 초당 상한이 있어 한꺼번에 묻지 않는다.
  for (const each of stops) {
    if (Date.now() - started > QUESTION_MS) throw new TransitLookupError("unavailable");
    const routes = await bus.arrivals(each.number, signal);
    asked.push({ ...each, routes, serving: routes.filter(serves) });
  }

  // 자료가 비어 온 정류장은 그 노선이 서지 않는다는 뜻이 아니다. 빼면 반대 방향을 답하게 된다.
  const possible = asked.filter(({ routes, serving }) => serving.length || !routes.length);
  const [only] = possible;
  if (!only) {
    const here = asked.flatMap(({ routes }) => routes);
    return { routes_here: unique(here, "route", MAX_ROUTES), note: ROUTE_NOT_HERE };
  }
  if (possible.length === 1 && only.serving.length) return stopAnswer(only, only.serving);
  return {
    stops: possible.map(({ number, name, serving }) => ({
      number,
      name,
      toward: unique(serving, "toward", 3),
      next_stops: unique(serving, "next_stop", 3),
      no_live_data: !serving.length || undefined,
    })),
    note: possible.some(({ serving }) => serving.length) ? CHOOSE_STOP : NO_BUS_INFO,
  };
}
