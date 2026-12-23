import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestSharedTime } from "./shared-time.js";

const args = {
  ...{ person: "Bea", from_day: "2027-03-10", days: 3, minutes: 60 },
  ...{ connection: "link-1", hours: '[[1,2,3,4,5],540,1080,"UTC"]', told: false },
};
/** 문지기를 지난 부탁. 누른 승인을 넘겨받은 것이 기본이다. */
function send(call: object, side: () => Promise<unknown> = async () => null, more: object = {}) {
  const hours = { days: [5, 4, 3, 2, 1], startMinute: 540, endMinute: 1080, timeZone: "UTC" };
  const findMany = vi.fn(async () => [{ linkId: "link-1", label: "Bea", ...hours, ...more }]);
  const run = { count: async () => 1 };
  const ctx = {
    deps: { prisma: { run, personLinkSide: { findMany, findFirst: side } } },
    run: { id: "run-1", userId: "ann" },
  };
  const approved = {
    args,
    claimedEffect: true,
    bypassApproval: false,
    finish: async (result: unknown) => result,
    ...call,
  };
  const [context, request] = [ctx, approved] as unknown as Parameters<typeof requestSharedTime>;
  return { result: requestSharedTime(context, request), findMany };
}

describe("requestSharedTime", () => {
  // 2027-03-10은 수요일이다.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T08:00Z") }));
  afterEach(() => void vi.useRealTimers());

  it.each([
    ["no one pressed a card", { claimedEffect: false }],
    ["a rule or mode let it through", { bypassApproval: true }],
    ["the person was never settled", { args: { person: "Bea" } }],
  ])("sends nothing when %s", async (_, call) => {
    const { result, findMany } = send(call);
    expect(await result).toEqual({ error: expect.stringContaining("did not allow") });
    expect(findMany).not.toHaveBeenCalled();
  });

  it("says the same when the connection ends while it is being sent", async () => {
    expect(await send({}).result).toEqual({ error: expect.stringContaining("connected to") });
  });

  it.each([
    ["other hours are shown now", { args }, { startMinute: 0 }, "changed the days or hours"],
    ["another zone is used now", { args }, { timeZone: "Asia/Seoul" }, "changed the days or hours"],
    ["the last start went by", { args: { ...args, days: 1 } }, {}, "no time to meet"],
    ["it tells much now and the card did not say so", { args }, {}, "guess most of the user"],
  ])("sends nothing when %s", async (_, call, more, why) => {
    vi.setSystemTime(new Date("2027-03-10T17:00Z"));
    const side = vi.fn();
    expect(await send(call, side, more).result).toEqual({ error: expect.stringContaining(why) });
    expect(side).not.toHaveBeenCalled();
    // 카드가 이미 알렸으면 그대로 보낸다.
    if (!why.startsWith("guess")) return;
    await send({ args: { ...args, told: true } }, side).result;
    expect(side).toHaveBeenCalled();
  });

  it("does not turn an unknown failure into an answer", async () => {
    const down = async () => Promise.reject(new Error("database down"));
    await expect(send({}, down).result).rejects.toThrow("database down");
  });
});
