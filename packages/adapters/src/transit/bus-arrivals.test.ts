import { toolResultTaintsRun } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { TRANSIT_FAILURES } from "./transit.prompt.js";
import type { Answer, Call } from "./transit.test-support.js";
import { fakeTransitService, KEY, later, runTools } from "./transit.test-support.js";

const service = fakeTransitService();
const ask = (calls: Call[], options = {}) =>
  runTools(calls, { env: { SEOUL_BUS_API_KEY: KEY }, ...options });
const at = (stop: string, route?: string): Call => [
  "bus_arrivals",
  route ? { stop, route } : { stop },
];

const xml = (fields: object) =>
  Object.entries(fields)
    .map(([key, value]) => `<${key}>${value}</${key}>`)
    .join("");
const rows = (list: object[], headerCd = "0") => {
  const msgHeader = xml({ headerCd, headerMsg: "안내", itemCount: 0 });
  const msgBody = list.map((row) => xml({ itemList: xml(row) })).join("");
  return { body: xml({ ServiceResult: xml({ comMsgHeader: "", msgHeader, msgBody }) }) };
};
const portal = (returnAuthMsg: string) => ({
  body: xml({ OpenAPI_ServiceResponse: xml({ cmmMsgHeader: xml({ returnAuthMsg }) }) }),
});

const bus = (arsId: string, route: string, more = {}) => ({
  arsId,
  stNm: "시험정류장",
  rtNm: route,
  busRouteAbrv: route,
  adirection: arsId === "12121" ? "정릉" : "개포동",
  nxtStn: arsId === "12121" ? "북쪽정류장" : "남쪽정류장",
  arrmsg1: "3분5초후[2번째 전]",
  arrmsg2: "출발대기",
  repTm1: "2026-12-23 19:39:41.0",
  isLast1: "0",
  isLast2: "0",
  firstTm: "0400",
  lastTm: "20261223224000",
  ...more,
});
const stop = (arsId: string, stNm = "시험정류장") => ({ arsId, stNm });

/** 이름이 같은 양쪽 정류장과, 정류장마다의 답. */
const twoStops = (arrivals: Record<string, Answer>) => {
  const found = [stop("12121"), stop("12122"), stop("12999", "시험정류장입구"), stop("0")];
  service.answer = ({ searchParams }) => arrivals[searchParams.get("arsId") ?? ""] ?? rows(found);
};
const north = { number: "12121", toward: ["정릉"], next_stops: ["북쪽정류장"] };
const south = { number: "12122", toward: ["개포동"], next_stops: ["남쪽정류장"] };

describe("정류장 하나", () => {
  it("문구 그대로, 막차와 몇 초 전 자료인지와 출처를 함께 준다", async () => {
    const last = { isLast1: "1", repTm2: "2026-12-23 19:39:00.0", isLast2: "1" };
    service.answer = () => rows([bus("12121", "143", last), bus("12121", "402")]);
    const { results, tools } = await ask([at("12-121", "143번")]);
    expect(results).toEqual([
      {
        source: "서울특별시",
        as_of: "19:40:00",
        stop: { number: "12121", name: "시험정류장" },
        routes: [
          {
            route: "143",
            toward: "정릉",
            next_stop: "북쪽정류장",
            buses: [
              { status: "3분5초후[2번째 전]", reported_seconds_ago: 19, last_bus: true },
              { status: "출발대기", reported_seconds_ago: 60, last_bus: true },
            ],
            first_bus_at: "04:00",
            last_bus_at: "22:40",
          },
        ],
      },
    ]);
    expect(service.asked[0]!.searchParams.get("serviceKey")).toBe(KEY);
    expect(tools).toContain("bus_arrivals");
    expect(tools).not.toContain("subway_arrivals");
    expect(toolResultTaintsRun("bus_arrivals")).toBe(true);
  });

  it.each([
    ["2026-12-23 19:37:00.0", { reported_seconds_ago: 180 }],
    ["2026-12-23 19:36:59.0", { reported_seconds_ago: 181, old_report: true }],
    ["어제 같은 시각", { reported_seconds_ago: 86_419, old_report: true }],
    ["", {}],
    // 이 서버의 시계보다 앞선 자료는 나이를 셈할 수 없다.
    ["2026-12-23 19:50:00.0", {}],
  ])("보고 시각이 %s이면 얼마나 지난 자료인지 알린다", async (repTm1, age) => {
    const time = repTm1.replace("어제 같은 시각", "2026-12-22 19:39:41.0");
    service.answer = () => rows([bus("12121", "143", { repTm1: time, arrmsg2: "" })]);
    const { results } = await ask([at("12121")]);
    const buses = [{ status: "3분5초후[2번째 전]", ...age }];
    expect(results).toEqual([
      expect.objectContaining({ routes: [expect.objectContaining({ buses })] }),
    ]);
  });

  it("도착 문구가 없으면 시간을 모른다고 알린다", async () => {
    service.answer = () => rows([bus("12121", "143", { arrmsg1: "", arrmsg2: "" })]);
    const { results } = await ask([at("12121")]);
    expect(results).toMatchObject([
      { routes: [{ buses: [] }], note: expect.stringContaining("not that service has ended") },
    ]);
  });

  it("마을버스는 두 노선 이름 중 어느 쪽으로 물어도 찾고, 순번으로 온 정류장은 옮기지 않는다", async () => {
    service.answer = () => rows([bus("12121", "01", { rtNm: "마포01", nxtStn: "23" })]);
    const { results } = await ask([at("12121", "마포01"), at("12121", "01")]);
    for (const result of results)
      expect(result).toMatchObject({ routes: [{ route: "01", next_stop: undefined }] });
  });

  it("없는 번호와 없는 이름은 운행이 끝났다고 하지 않는다", async () => {
    service.answer = () => rows([], "4");
    // 포털이 주소용으로 바꿔 준 키도 같은 키로 보낸다.
    const env = { SEOUL_BUS_API_KEY: encodeURIComponent(KEY) };
    const { results } = await ask([at("99999"), at("없는정류장")], { env });
    expect(results).toMatchObject([
      {
        stops: [{ number: "99999" }],
        note: expect.stringContaining("Do not say service has ended"),
      },
      { note: expect.stringContaining("no stop with that name") },
    ]);
    expect(service.asked[0]!.searchParams.get("serviceKey")).toBe(KEY);
  });
});

describe("이름이 같은 정류장", () => {
  it("고르지 않고 방향을 붙여 되묻고, 한쪽에만 서는 노선은 바로 답한다", async () => {
    const both = [bus("12122", "143"), bus("12122", "402")];
    twoStops({ 12121: rows([bus("12121", "143")]), 12122: rows(both) });
    const { results } = await ask(["143", "402", "999"].map((route) => at("시험정류장", route)));
    expect(results).toMatchObject([
      { stops: [north, south], note: expect.stringContaining("Ask the user which one") },
      { stop: { number: "12122" }, routes: [{ route: "402", toward: "개포동" }] },
      { routes_here: ["143", "402"] },
    ]);
    // 이름 한 번과 정류장 둘. 이어진 물음은 받아 둔 것을 쓴다.
    expect(service.asked).toHaveLength(3);
  });

  it.each(["4", "23"])(
    "한쪽 자료가 비면(%s) 반대쪽을 답하지 않고 그쪽도 함께 보인다",
    async (code) => {
      twoStops({ 12121: rows([], code), 12122: rows([bus("12122", "143")]) });
      const { results } = await ask([at("시험정류장", "143"), at("시험정류장", "999")]);
      const empty = { number: "12121", name: "시험정류장", no_live_data: true };
      expect(results).toMatchObject([
        { stops: [empty, south], note: expect.stringContaining("no_live_data") },
        // 다른 쪽에 서지 않는 노선이 자료가 빈 쪽에 서는지는 모른다.
        { stops: [empty], note: expect.stringContaining("the times are not known") },
      ]);
      expect(JSON.stringify(results)).not.toContain("3분5초후");
    },
  );

  it("한쪽을 읽지 못하면 반대쪽을 답하지 않는다", async () => {
    twoStops({ 12121: rows([]), 12122: rows([bus("12122", "143")]) });
    const { results } = await ask([at("시험정류장", "143")]);
    expect(results).toEqual([{ error: TRANSIT_FAILURES.unavailable }]);
  });

  it("8곳이 넘으면 하나씩 묻지 않고 이름을 좁혀 달라고 한다", async () => {
    const stops = Array.from({ length: 9 }, (_, index) => stop(`1200${index + 1}`));
    service.answer = () => rows(stops);
    const { results } = await ask([at("시험정류장", "143")]);
    expect(results).toMatchObject([{ note: expect.stringContaining("Too many stops") }]);
    expect(service.asked).toHaveLength(1);
  });

  it("답이 늦어 15초가 지나면 다음 정류장을 묻지 않는다", async () => {
    const stops = Array.from({ length: 8 }, (_, index) => stop(`1200${index + 1}`));
    service.answer = ({ searchParams }) => {
      later(7);
      const arsId = searchParams.get("arsId");
      return rows(arsId ? [bus(arsId, "143")] : stops);
    };
    const { results } = await ask([at("시험정류장", "143")]);
    expect(results).toEqual([{ error: TRANSIT_FAILURES.unavailable }]);
    expect(service.asked).toHaveLength(3);
  });
});

it.each<[string, Answer, keyof typeof TRANSIT_FAILURES]>([
  ["알 수 없는 응답", { body: "<html>점검 중</html>" }, "unavailable"],
  ["시스템 오류 번호", rows([], "1"), "unavailable"],
  ["정상이라면서 줄이 없음", rows([]), "unavailable"],
  ["정상이라면서 칸 이름이 다름", rows([{ stationNo: "12121", name: "시험" }]), "unavailable"],
  ["정상이라면서 이름 칸이 다름", rows([{ arsId: "12121", name: "시험" }]), "unavailable"],
  ["틀린 키 번호 5", rows([], "5"), "key"],
  ["틀린 키 번호 6", rows([], "6"), "key"],
  ["틀린 키 번호 7", rows([], "7"), "key"],
  ["하루 횟수 초과", rows([], "8"), "limit"],
  ["포털 횟수 초과", portal("LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR"), "limit"],
  ["포털의 틀린 키", portal("SERVICE_KEY_IS_NOT_REGISTERED_ERROR"), "key"],
])("%s: 까닭만 알리고, 물은 곳을 로그에 남기지 않고, 담아 두지 않는다", async (_, given, why) => {
  service.answer = () => given;
  const { results, logs } = await ask([at("보랏빛고래"), at("보랏빛고래")]);
  const error = TRANSIT_FAILURES[why];
  expect(results).toEqual([{ error }, { error }]);
  expect(service.asked).toHaveLength(2);
  expect(logs).toContain("transit.lookup_failed");
  expect(logs).not.toContain("보랏빛고래");
  expect(logs).not.toContain(encodeURIComponent("보랏빛고래"));
});
