import { toolResultTaintsRun } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { TRANSIT_FAILURES } from "./transit.prompt.js";
import type { Answer, Call } from "./transit.test-support.js";
import { fakeTransitService, KEY, later, runTools } from "./transit.test-support.js";

const service = fakeTransitService();
const ask = (calls: Call[], options = {}) =>
  runTools(calls, { env: { SEOUL_SUBWAY_API_KEY: KEY }, ...options });
const gangnam: Call = ["subway_arrivals", { station: "강남역" }];

const train = (more = {}) => ({
  subwayId: "1002",
  updnLine: "내선",
  trainLineNm: "성수행 - 역삼방면",
  btrainSttus: "일반",
  ordkey: "01003성수0",
  barvlDt: "300",
  recptnDt: "2026-12-23 19:38:30",
  arvlMsg2: "5분 후 (사당)",
  arvlMsg3: "사당",
  lstcarAt: "0",
  ...more,
});
const trains = (...rows: object[]) => ({
  body: JSON.stringify({
    errorMessage: { status: 200, code: "INFO-000", total: rows.length },
    realtimeArrivalList: rows,
  }),
});
const failed = (code: string) => ({ body: JSON.stringify({ status: 500, code, total: 0 }) });

describe("도구를 주는 조건", () => {
  it("키를 넣은 서버에서만 보인다", async () => {
    expect((await ask([])).tools).toContain("subway_arrivals");
    expect((await ask([], { env: { SEOUL_SUBWAY_API_KEY: " " } })).tools).not.toMatch(/_arrivals/);
  });

  it("주지 않은 도구는 이름을 불러도 바깥에 묻지 않는다", async () => {
    const off = [
      { env: { SEOUL_SUBWAY_API_KEY: "" } },
      { bot: { disabledBuiltinTools: ["subway_arrivals"] } },
    ];
    for (const options of off)
      expect((await ask([gangnam], options)).results).toEqual([{ error: expect.any(String) }]);
    expect(service.asked).toEqual([]);
  });

  it("바깥 글을 읽은 실행으로 표시한다", () => {
    expect(toolResultTaintsRun("subway_arrivals")).toBe(true);
  });

  it("주소를 바꿀 수 있는 이름은 보내지 않는다", async () => {
    const places = ["..", "강남/../서울", "강남?", ""];
    const { results } = await ask(places.map((station) => ["subway_arrivals", { station }]));
    expect(results).toEqual(places.map(() => ({ error: "Pass station as one station's name." })));
    expect(service.asked).toEqual([]);
  });
});

describe("도착 정보", () => {
  it("자료가 늦은 만큼 남은 시간을 줄이고, 지나갔거나 알 수 없는 열차는 뺀다", async () => {
    service.answer = () =>
      trains(
        train({ ordkey: "02005성수0", lstcarAt: "1", barvlDt: "0", btrainSttus: "급행" }),
        train({ subwayId: "1077" }),
        // 11분 전에 한 역 앞이던 열차.
        train({ ordkey: "01001성수0", barvlDt: "0", recptnDt: "2026-12-23 19:29:00" }),
        train({ recptnDt: "" }),
        train({ ordkey: "", barvlDt: "0" }),
        // 이 서버의 시계보다 10분 앞선 자료.
        train({ recptnDt: "2026-12-23 19:50:00" }),
      );
    const { results } = await ask([gangnam]);
    const common = { direction: "내선", train: "성수행 - 역삼방면", status: "5분 후 (사당)" };
    const at = { train_at: "사당", reported_at: "19:38:30" };
    expect(results).toEqual([
      {
        source: "서울특별시",
        as_of: "19:40:00",
        trains: [
          { line: "2호선", ...common, ...at, type: "급행", last_train: true },
          { line: "신분당선", ...common, ...at, arrives_in_seconds: 210 },
        ],
        trains_left_out: 4,
      },
    ]);
    const path = `/api/subway/${KEY}/json/realtimeStationArrival/0/60/강남`;
    expect(service.asked.map(({ pathname }) => decodeURIComponent(pathname))).toEqual([path]);
  });

  it("다시 쓰는 답도 묻는 때에 맞춰 셈하고, 모두 지나갔으면 새 자료가 없다고 한다", async () => {
    service.answer = () => trains(train({ barvlDt: "100" }));
    const { results } = await ask([gangnam, gangnam], { between: () => later(25) });
    expect(results).toMatchObject([
      { as_of: "19:40:00", trains: [{ arrives_in_seconds: 10 }] },
      { as_of: "19:40:25", trains: [{ arrives_in_seconds: 0 }] },
    ]);
    expect(service.asked).toHaveLength(1);
    later(600);
    const { results: old } = await ask([gangnam]);
    expect(old).toMatchObject([{ trains: [], note: expect.stringContaining("no fresh data") }]);
  });

  it("열차가 없다는 답은 이름이 틀렸을 수도 있다고 알린다", async () => {
    service.answer = () => failed("INFO-200");
    const { results } = await ask([["subway_arrivals", { station: "천호" }]]);
    expect(results).toMatchObject([{ trains: [], note: expect.stringContaining("Say both") }]);
    expect(decodeURIComponent(service.asked[0]!.pathname)).toMatch(/천호\(풍납토성\)$/);
  });
});

it.each<[string, Answer, keyof typeof TRANSIT_FAILURES]>([
  ["연결이 끊김", undefined, "unavailable"],
  ["HTTP 500", { status: 500, body: KEY }, "unavailable"],
  ["HTTP 429", { status: 429, body: "" }, "limit"],
  ["HTTP 401", { status: 401, body: KEY }, "key"],
  ["HTTP 403", { status: 403, body: KEY }, "key"],
  ["깨진 응답", { body: "{" }, "unavailable"],
  ["정상이라면서 빈 목록", trains(), "unavailable"],
  ["정상이라면서 목록 이름이 다름", { body: '{"code":"INFO-000","rows":[{}]}' }, "unavailable"],
  ["서버 오류", failed("ERROR-500"), "unavailable"],
  ["틀린 키", failed("INFO-100"), "key"],
])("%s: 까닭만 알리고 물은 곳을 로그에 남기지 않는다", async (_, given, why) => {
  service.answer = () => given;
  const { results, logs } = await ask([["subway_arrivals", { station: "보랏빛고래" }]]);
  expect(results).toEqual([{ error: TRANSIT_FAILURES[why] }]);
  expect(logs).toContain("transit.lookup_failed");
  expect(logs).not.toContain("보랏빛고래");
  expect(logs).not.toContain(encodeURIComponent("보랏빛고래"));
});
