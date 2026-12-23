import { isRecord } from "@rakazo/core";
import { fieldText, seoulTime } from "../../../transit/seoul-fields.js";
import { TransitLookupError, TransitRequests } from "../../../transit/transit-requests.js";

// https로는 열리지 않는다(2026-12-23 확인).
const SUBWAY_API = "http://swopenapi.seoul.go.kr/api/subway/";
/** 이어서 묻는 같은 물음이 횟수를 다시 쓰지 않을 만큼만 둔다. 남은 시간은 답할 때 셈한다. */
const KEPT_MS = 30_000;
const MAX_TRAINS = 60;

type Train = {
  line?: string;
  direction?: string;
  train?: string;
  type?: string;
  status?: string;
  train_at?: string;
  last_train?: true;
  /** 이 역에 닿기까지 걸리는 시간. 자료를 만든 `reportedAt` 때 기준이다. */
  seconds?: number;
  stationsAway?: number;
  reportedAt?: number;
};

/** 1001~1009는 번호가 곧 호선이다. */
const SUBWAY_LINES: Record<string, string> = {
  1032: "GTX-A",
  1061: "중앙선",
  1063: "경의중앙선",
  1065: "공항철도",
  1067: "경춘선",
  1075: "수인분당선",
  1077: "신분당선",
  1081: "경강선",
  1092: "우이신설선",
  1093: "서해선",
};
const subwayLine = (id: string) => (/^100[1-9]$/.test(id) ? `${id[3]}호선` : SUBWAY_LINES[id]);

/** 흔히 부르는 이름과 서비스가 쓰는 이름이 다른 역. 서비스 문서에 적힌 것만 둔다. */
const STATION_NAMES = new Map([
  ["응암", "응암순환(상선)"],
  ["공릉", "공릉(서울산업대입구)"],
  ["남한산성입구", "남한산성입구(성남법원, 검찰청)"],
  ["대모산입구", "대모산"],
  ["천호", "천호(풍납토성)"],
  ["몽촌토성", "몽촌토성(평화의문)"],
]);

function readTrains(body: string): Train[] {
  const parsed: unknown = JSON.parse(body);
  const answer = isRecord(parsed) ? parsed : {};
  // 정상 응답은 errorMessage 안에, 오류 응답은 바로 겉에 번호를 둔다.
  const code = isRecord(answer.errorMessage) ? answer.errorMessage.code : answer.code;
  if (code === "INFO-200") return [];
  if (code !== "INFO-000")
    throw new TransitLookupError(
      code === "INFO-100" ? "key" : "unavailable",
      typeof code === "string" ? code.match(/^[A-Z]+-\d+$/)?.[0] : undefined,
    );
  const list = answer.realtimeArrivalList;
  const rows = Array.isArray(list) ? list.filter(isRecord) : [];
  // 열차가 없다는 답은 INFO-200이 따로 있다. 정상이라면서 비었으면 응답 모양이 달라진 것이다.
  if (!rows.length) throw new TransitLookupError("unavailable", "no_rows");
  // 순번(ordkey 앞 5자리)은 상하행, 몇 번째 열차, 남은 정류장 수를 차례로 이어 붙인 것이다.
  const order = (row: Record<string, unknown>) => `${row.subwayId}${fieldText(row, "ordkey")}`;
  return rows
    .sort((a, b) => order(a).localeCompare(order(b)))
    .map((row) => {
      const type = fieldText(row, "btrainSttus");
      const stationsAway = fieldText(row, "ordkey")?.match(/^\d{2}(\d{3})/)?.[1];
      return {
        line: subwayLine(String(row.subwayId)),
        direction: fieldText(row, "updnLine"),
        train: fieldText(row, "trainLineNm"),
        type: type === "일반" ? undefined : type,
        status: fieldText(row, "arvlMsg2"),
        train_at: fieldText(row, "arvlMsg3"),
        last_train: row.lstcarAt === "1" || undefined,
        seconds: Number(row.barvlDt) || undefined,
        stationsAway: stationsAway === undefined ? undefined : Number(stationsAway),
        reportedAt: seoulTime(fieldText(row, "recptnDt")),
      };
    });
}

export class SeoulSubway {
  private readonly requests = new TransitRequests("subway");

  constructor(private readonly apiKey: string) {}

  arrivals(station: string, signal: AbortSignal): Promise<Train[]> {
    const spoken = station.replace(/(?<=.)역$/, "");
    const path = [this.apiKey, "json", "realtimeStationArrival", "0", String(MAX_TRAINS)];
    const name = STATION_NAMES.get(spoken) ?? spoken;
    const url = new URL([...path, name].map(encodeURIComponent).join("/"), SUBWAY_API);
    return this.requests.get(url, KEPT_MS, readTrains, signal);
  }
}
