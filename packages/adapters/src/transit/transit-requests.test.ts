import { describe, expect, it, vi } from "vitest";
import { fakeTransitService, later } from "./transit.test-support.js";
import { TransitLookupError, TransitRequests } from "./transit-requests.js";

const service = fakeTransitService();
const never = new AbortController().signal;
const KEPT_MS = 30_000;
const ask = (requests: TransitRequests, path: string | number, signal = never) =>
  requests.get(new URL(`http://transit.test/${path}`), KEPT_MS, String, signal);
const unavailable = expect.objectContaining({ reason: "unavailable" });

describe("담아 두기", () => {
  it("30초 안의 같은 물음은 다시 보내지 않고, 지나면 새로 묻는다", async () => {
    const requests = new TransitRequests("test");
    service.answer = () => ({ body: `답 ${service.asked.length}` });
    expect(await ask(requests, "a")).toBe("답 1");
    later(29);
    expect(await ask(requests, "a")).toBe("답 1");
    later(1);
    expect(await ask(requests, "a")).toBe("답 2");
  });

  it("받지 못한 답과 읽지 못한 답은 담지 않는다", async () => {
    const requests = new TransitRequests("test");
    service.answer = () => (service.asked.length === 1 ? undefined : { body: "답" });
    await expect(ask(requests, "a")).rejects.toEqual(unavailable);
    const unreadable = () => {
      throw new TransitLookupError("unavailable");
    };
    const url = new URL("http://transit.test/a");
    await expect(requests.get(url, KEPT_MS, unreadable, never)).rejects.toEqual(unavailable);
    expect(await ask(requests, "a")).toBe("답");
    expect(service.asked).toHaveLength(3);
  });
});

describe("바깥 응답의 한도", () => {
  it.each([301, 302, 307, 308])("%i로 다른 곳을 가리켜도 따라가지 않는다", async (status) => {
    service.answer = ({ pathname }) =>
      pathname === "/a" ? { status, location: "/other.test/b", body: "" } : { body: "딴 곳" };
    await expect(ask(new TransitRequests("test"), "a")).rejects.toEqual(unavailable);
    expect(service.asked.map(({ host }) => host)).toEqual(["transit.test"]);
  });

  it("8초 안에 답이 없으면 그만둔다", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    // 백 배 빠르게 흐르는 제한 시간.
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms / 100));
    service.answer = () => "hang";
    await expect(ask(new TransitRequests("test"), "a")).rejects.toEqual(unavailable);
    expect(spy).toHaveBeenCalledWith(8_000);
  }, 2_000);

  it("1MB가 넘는 답은 읽지 않는다", async () => {
    const megabyte = 1024 * 1024;
    service.answer = ({ pathname }) => ({ body: "x".repeat(megabyte + Number(pathname.slice(1))) });
    const requests = new TransitRequests("test");
    expect(await ask(requests, 0)).toHaveLength(megabyte);
    await expect(ask(requests, 1)).rejects.toEqual(unavailable);
  });

  it("실행을 멈추면 기다리지 않고, 받지 못한 것으로 적지 않는다", async () => {
    const run = new AbortController();
    service.answer = () => {
      run.abort(new Error("멈춤"));
      return "hang";
    };
    await expect(ask(new TransitRequests("test"), "a", run.signal)).rejects.toThrow("멈춤");
  }, 2_000);
});

it("1분에 30건, 하루에 900건에서 멈추고 서울의 다음 날 다시 묻는다", async () => {
  const sent = vi.fn(async () => new Response("답"));
  vi.stubGlobal("fetch", sent);
  const refused = { reason: "limit", code: "own_limit" };
  const requests = new TransitRequests("test");
  let place = 0;
  for (let minute = 0; minute < 30; minute += 1) {
    for (let count = 0; count < 30; count += 1) await ask(requests, place++);
    await expect(ask(requests, place++)).rejects.toMatchObject(refused);
    later(60);
  }
  expect(sent).toHaveBeenCalledTimes(900);
  await expect(ask(requests, place++)).rejects.toMatchObject(refused);
  vi.setSystemTime(new Date("2026-12-23T23:59:59+09:00"));
  await expect(ask(requests, place++)).rejects.toMatchObject(refused);
  later(1);
  await expect(ask(requests, place++)).resolves.toBe("답");
});
