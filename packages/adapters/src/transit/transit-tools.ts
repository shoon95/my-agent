import type { SeoulSubway } from "../providers/transit/seoul/seoul-subway.js";
import type { ToolHandlers } from "../runs/tools/run-tool-gate.js";
import { busArrivals } from "./bus-arrivals.js";
import { reportAge, seoulClock } from "./seoul-fields.js";
import {
  BUS_ARGS_ERROR,
  NO_FRESH_TRAINS,
  NO_TRAINS,
  SUBWAY_ARGS_ERROR,
  TRANSIT_FAILURES,
  TRANSIT_OFF,
  TRANSIT_SOURCE,
} from "./transit.prompt.js";
import { busArrivalsArgs, subwayArrivalsArgs } from "./transit.tool-definition.js";
import { TransitLookupError } from "./transit-requests.js";

/** 서비스 문서의 보정 예시: 자료가 2분 늦으면 열차는 한 역을 더 갔다. */
const SECONDS_PER_STATION = 120;
/** 역에 서 있는 동안은 아직 탈 수 있다. */
const STOPPED_SECONDS = 60;

async function subwayArrivals(subway: SeoulSubway, station: string, signal: AbortSignal) {
  const reported = await subway.arrivals(station, signal);
  const trains = reported.flatMap(({ seconds, stationsAway, reportedAt, ...train }) => {
    const age = reportAge(reportedAt);
    const trip = seconds ?? (stationsAway ?? Number.NaN) * SECONDS_PER_STATION;
    // 이미 지나갔거나, 지나갔는지 알 수 없는 열차는 온다고 하지 않는다.
    if (age === undefined || !(age <= trip + STOPPED_SECONDS)) return [];
    const arrives_in_seconds = seconds && Math.max(0, seconds - age);
    return [{ ...train, arrives_in_seconds, reported_at: seoulClock(reportedAt!) }];
  });
  return {
    source: TRANSIT_SOURCE,
    as_of: seoulClock(Date.now()),
    trains,
    ...(trains.length < reported.length && { trains_left_out: reported.length - trains.length }),
    ...(!trains.length && { note: reported.length ? NO_FRESH_TRAINS : NO_TRAINS }),
  };
}

/** 받지 못한 까닭을 봇이 옮길 말로 바꾼다. 서비스가 준 오류 글은 싣지 않는다. */
const orFailure = <T>(answer: Promise<T>) =>
  answer.catch((error: unknown) => {
    if (!(error instanceof TransitLookupError)) throw error;
    return { error: TRANSIT_FAILURES[error.reason] };
  });

export const transitToolHandlers: ToolHandlers = {
  async bus_arrivals(ctx, call) {
    const { bus } = ctx.providers.transit;
    if (!bus) return call.finish({ error: TRANSIT_OFF });
    const input = busArrivalsArgs.safeParse(call.args);
    if (!input.success) return call.finish({ error: BUS_ARGS_ERROR });
    return call.finish(await orFailure(busArrivals(bus, input.data, ctx.context.signal)));
  },
  async subway_arrivals(ctx, call) {
    const { subway } = ctx.providers.transit;
    if (!subway) return call.finish({ error: TRANSIT_OFF });
    const input = subwayArrivalsArgs.safeParse(call.args);
    if (!input.success) return call.finish({ error: SUBWAY_ARGS_ERROR });
    return call.finish(
      await orFailure(subwayArrivals(subway, input.data.station, ctx.context.signal)),
    );
  },
};
