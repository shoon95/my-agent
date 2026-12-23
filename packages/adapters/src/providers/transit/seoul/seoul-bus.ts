import { isRecord } from "@rakazo/core";
import { XMLParser } from "fast-xml-parser";
import { fieldText, seoulTime } from "../../../transit/seoul-fields.js";
import { TransitLookupError, TransitRequests } from "../../../transit/transit-requests.js";

// https로는 열리지 않는다(2026-12-23 확인).
const BUS_API = "http://ws.bus.go.kr/api/rest/stationinfo/";
/** 어느 정류장인지 되묻고 답을 받는 사이의 두 번째 물음이 횟수를 다시 쓰지 않을 만큼만 둔다. */
const ARRIVALS_KEPT_MS = 30_000;
/** 정류장 이름과 번호는 하루 안에 거의 바뀌지 않는다. */
const STOPS_KEPT_MS = 6 * 60 * 60 * 1000;

type Row = Record<string, unknown>;
export type BusStop = { number: string; name?: string };
export type BusRoute = {
  route: string;
  /** 서비스가 따로 관리하는 노선 이름. 마을버스는 이쪽에만 온전한 이름이 있을 수 있다. */
  otherName?: string;
  stopName?: string;
  toward?: string;
  next_stop?: string;
  /** 다음 버스와 그다음 버스. `status`는 서비스가 준 문구 그대로다. */
  buses: { status: string; last_bus?: true; reportedAt?: number }[];
  first_bus_at?: string;
  last_bus_at?: string;
};

const xml = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });

/** `key`가 든 것을 모두 모은다. 서비스 문서마다 묶는 이름이 달라 이름에 기대지 않는다. */
function withKey(node: unknown, key: string): Row[] {
  if (Array.isArray(node)) return node.flatMap((item) => withKey(item, key));
  if (!isRecord(node)) return [];
  return key in node ? [node] : Object.values(node).flatMap((child) => withKey(child, key));
}

/** `0440` 또는 `20261223044000`을 `04:40`으로. */
function clock(value: string | undefined): string | undefined {
  const [, hour, minute] = value?.match(/^(?:\d{8})?(\d{2})(\d{2})(?:\d{2})?$/) ?? [];
  return hour && `${hour}:${minute}`;
}

/** 결과 번호: http://api.bus.go.kr/contents/sub02/errGuide.html */
const NOTHING_FOUND = new Set(["4", "23"]);
const FAILURES: Record<string, "key" | "limit"> = { 5: "key", 6: "key", 7: "key", 8: "limit" };

/** 결과가 없다는 번호면 빈 목록. 정상이라면서 읽을 줄이 없으면 응답 모양이 달라진 것이다. */
function readRows<T>(body: string, read: (row: Row) => T | undefined): T[] {
  const parsed: unknown = xml.parse(body);
  const code = withKey(parsed, "headerCd")[0]?.headerCd;
  if (typeof code !== "string") {
    // 공공데이터포털이 서비스에 닿기 전에 막은 것이다.
    if (/LIMITED_NUMBER_OF_SERVICE_REQUESTS/.test(body)) throw new TransitLookupError("limit");
    if (/SERVICE_KEY|ACCESS_DENIED|PERMISSION_DENIED|DEADLINE_HAS_EXPIRED/.test(body))
      throw new TransitLookupError("key");
    throw new TransitLookupError("unavailable");
  }
  if (NOTHING_FOUND.has(code)) return [];
  if (code !== "0")
    throw new TransitLookupError(FAILURES[code] ?? "unavailable", `headerCd ${Number(code)}`);
  const rows = withKey(parsed, "arsId").flatMap((row) => read(row) ?? []);
  if (!rows.length) throw new TransitLookupError("unavailable", "no_rows");
  return rows as T[];
}

function readRoute(row: Row): BusRoute | undefined {
  const names = [fieldText(row, "busRouteAbrv"), fieldText(row, "rtNm")];
  const [route, otherName] = names.filter((name) => name !== undefined);
  if (!route) return undefined;
  const next = fieldText(row, "nxtStn");
  return {
    route,
    otherName,
    stopName: fieldText(row, "stNm"),
    toward: fieldText(row, "adirection"),
    // 문서 한 곳은 이 칸을 순번이라고 적었다. 숫자만 오면 이름이 아니다.
    next_stop: next && /^\d+$/.test(next) ? undefined : next,
    buses: ["1", "2"].flatMap((nth) => {
      const status = fieldText(row, `arrmsg${nth}`);
      const last_bus = row[`isLast${nth}`] === "1" || undefined;
      const reportedAt = seoulTime(fieldText(row, `repTm${nth}`));
      return status ? { status, last_bus, reportedAt } : [];
    }),
    first_bus_at: clock(fieldText(row, "firstTm")),
    last_bus_at: clock(fieldText(row, "lastTm")),
  };
}

export class SeoulBus {
  private readonly requests = new TransitRequests("bus");

  constructor(private readonly apiKey: string) {}

  async findStops(name: string, signal: AbortSignal): Promise<BusStop[]> {
    const read = (body: string) =>
      readRows(body, (row): BusStop | undefined => {
        const [number, stop] = [fieldText(row, "arsId"), fieldText(row, "stNm")];
        return number && stop ? { number, name: stop } : undefined;
      });
    const stops = await this.get("getStationByName", { stSrch: name }, STOPS_KEPT_MS, read, signal);
    // 번호가 없는 정류장은 0으로 오고, 도착 정보를 물을 수 없다.
    return stops.filter(({ number }) => /^(?!0+$)\d{5}$/.test(number));
  }

  arrivals(stopNumber: string, signal: AbortSignal): Promise<BusRoute[]> {
    const read = (body: string) => readRows(body, readRoute);
    return this.get("getStationByUid", { arsId: stopNumber }, ARRIVALS_KEPT_MS, read, signal);
  }

  private get<T>(
    operation: string,
    query: Record<string, string>,
    keepMs: number,
    read: (body: string) => T,
    signal: AbortSignal,
  ) {
    const url = new URL(operation, BUS_API);
    // 포털은 같은 키를 주소용으로 바꾼 모양으로도 준다. 그대로 넣으면 두 번 바뀌어 거절된다.
    const serviceKey = this.apiKey.replace(/%(?:2B|2F|3D)/gi, decodeURIComponent);
    url.search = new URLSearchParams({ serviceKey, ...query }).toString();
    return this.requests.get(url, keepMs, read, signal);
  }
}
