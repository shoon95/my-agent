import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changedSinceCard, requestSharedTime } from "./shared-time.js";

const approved = {
  ...{ person: "Bea", from_day: "2027-03-10", days: 3, minutes: 60 as const },
  ...{ connection: "link-1", hours: '[[1,2,3,4,5],540,1080,"UTC"]', told: false },
};

describe("requestSharedTime", () => {
  /** 문지기를 지난 부탁. 누른 승인을 넘겨받은 것이 기본이다. */
  const send = (call: object, findFirst: () => Promise<unknown> = async () => null) => {
    const prisma = { run: { count: async () => 1 }, personLinkSide: { findFirst } };
    const ctx = { deps: { prisma }, run: { id: "run-1", userId: "ann" } };
    const finish = async (result: unknown) => result;
    const pressed = { args: approved, claimedEffect: true, bypassApproval: false, finish, ...call };
    const [context, request] = [ctx, pressed] as unknown as Parameters<typeof requestSharedTime>;
    return requestSharedTime(context, request);
  };

  it.each([
    ["no one pressed a card", { claimedEffect: false }],
    ["a rule or mode let it through", { bypassApproval: true }],
    ["the person was never settled", { args: { person: "Bea" } }],
  ])("sends nothing when %s", async (_, call) => {
    const read = vi.fn();
    expect(await send(call, read)).toEqual({ error: expect.stringContaining("did not allow") });
    expect(read).not.toHaveBeenCalled();
  });

  it("does not turn an unknown failure into an answer", async () => {
    const down = async () => Promise.reject(new Error("database down"));
    await expect(send({}, down)).rejects.toThrow("database down");
  });
});

describe("changedSinceCard", () => {
  // 2027-03-10은 수요일이다. 세 시간 뒤면 그날의 마지막 시작이 지난다.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T14:00Z") }));
  afterEach(() => void vi.useRealTimers());

  type Side = Parameters<typeof changedSinceCard>[1][number];
  const hours = { days: [5, 4, 3, 2, 1], startMinute: 540, endMinute: 1080, timeZone: "UTC" };
  const side = (more: object = {}) =>
    ({ linkId: "link-1", label: "Bea", ...hours, ...more }) as Side;
  const later = () => vi.setSystemTime(new Date("2027-03-10T17:00Z"));

  it("lets the request go while everything is as the card said", () => {
    const others = side({ linkId: "link-2", label: "Cee" });
    expect(changedSinceCard(approved, [others, side({ label: "BEA" })])).toBeUndefined();
    later();
    expect(changedSinceCard({ ...approved, told: true }, [side()])).toBeUndefined();
  });

  it.each([
    ["no one has the name", [side({ label: "B" })], "NOT_FOUND"],
    ["someone else has the name", [side({ linkId: "link-2" })], "NOT_FOUND"],
    ["two people have the name", [side(), side({ linkId: "link-2", label: "bea" })], "SAME_NAME"],
    ["other hours are shown", [side({ endMinute: 1140 })], "HOURS_CHANGED"],
    ["another zone is used", [side({ timeZone: "Asia/Seoul" })], "HOURS_CHANGED"],
  ])("stops it when %s", (_, people, why) => {
    expect(changedSinceCard(approved, people)).toBe(why);
  });

  it("stops it when too little time is left", () => {
    later();
    expect(changedSinceCard({ ...approved, days: 1 }, [side()])).toBe("NO_TIME");
    expect(changedSinceCard(approved, [side()])).toBe("NOW_TELLING");
  });
});
