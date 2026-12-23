import { joinWords, row, say } from "@rakazo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolRequest } from "../runs/tools/run-tool-request.js";
import { changedSinceCard, prepareSharedTime, requestSharedTime } from "./shared-time.js";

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

// 2027-03-10은 수요일이다. 세 시간 뒤면 그날의 마지막 시작이 지난다.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-10T14:00Z") }));
afterEach(() => void vi.useRealTimers());

type Side = Parameters<typeof changedSinceCard>[1][number];
const hours = { days: [5, 4, 3, 2, 1], startMinute: 540, endMinute: 1080, timeZone: "UTC" };
const side = (more: object = {}) => ({ linkId: "link-1", label: "Bea", ...hours, ...more }) as Side;
const later = () => vi.setSystemTime(new Date("2027-03-10T17:00Z"));

describe("prepareSharedTime", () => {
  const cardFor = async (args: object, person = side(), secrets: string[] = []) => {
    const people = { count: async () => 1, findMany: async () => [person] };
    const ctx = { deps: { prisma: { run: people, personLinkSide: people } }, run: {}, secrets };
    const asked = { person: person.label, from_day: "2027-03-10", days: 3, minutes: 60, ...args };
    const request = { name: "request_shared_time", args: asked } as unknown as ToolRequest;
    const [context] = [ctx] as unknown as Parameters<typeof prepareSharedTime>;
    expect(await prepareSharedTime(context, request)).toBeUndefined();
    return request;
  };
  const always = [say("seesFreeTimes"), say("tellsDecline")];
  const hoursRow = (...at: [string, string, string]) =>
    row(say("shownHours"), joinWords([say("weekHours", ...at), " (UTC)"]));

  it("names the days, the length and the hours in phrases, which apps word", async () => {
    const { args, fleetSummary } = await cardFor({});
    expect(args).toEqual(approved);
    expect(fleetSummary).toEqual({
      title: say("askForTime", "Bea"),
      lines: [
        ...always,
        row(say("date"), say("someDays", "Wed 2027-03-10", "Fri 2027-03-12", "UTC")),
        row(say("meetingLength"), say("minutes", "60")),
        hoursRow("Mon, Tue, Wed, Thu, Fri", "09:00", "18:00"),
      ],
    });
    expect(joinWords(fleetSummary!.lines, "\n").text).toContain(
      "Date: Wed 2027-03-10 – Fri 2027-03-12 (UTC)\n",
    );
  });

  it("warns first that the request tells much", async () => {
    later();
    const { args, fleetSummary } = await cardFor({});
    expect(args.told).toBe(true);
    expect(fleetSummary!.lines.slice(0, 3)).toEqual([say("tellsSchedule"), ...always]);
  });

  it.each([
    [[0, 6], 1080, "Sat, Sun", "18:00"],
    [[0, 1, 2, 3, 4, 5, 6], 5, "Every day", "00:05"],
  ])("writes the days %j from Monday on, up to midnight", async (days, start, named, from) => {
    const shown = side({ days, startMinute: start, endMinute: 1440 });
    const { fleetSummary } = await cardFor({ from_day: "2027-03-13", days: 1 }, shown);
    const day = say("oneDay", "Sat 2027-03-13", "UTC");
    expect(fleetSummary!.lines).toContainEqual(row(say("date"), day));
    expect(fleetSummary!.lines).toContainEqual(hoursRow(named, from, "24:00"));
  });

  it("keeps the question in phrases when the name holds a secret or formatting", async () => {
    const { args, fleetSummary } = await cardFor({}, side({ label: "[Bea](hush-1)" }), ["hush-1"]);
    expect(args.person).toBe("[Bea](hush-1)");
    expect(fleetSummary!.title).toEqual(say("askForTime", "\\[Bea\\](\\[redacted\\])"));
    expect(fleetSummary!.lines.slice(0, 2)).toEqual(always);
  });

  it("shows the whole name in a row where the question has no room for its hidden signs", async () => {
    const label = `${"\u200b".repeat(19)} 4242 4242 4242 4242`;
    const { fleetSummary } = await cardFor({}, side({ label }));
    expect(joinWords([fleetSummary!.title]).text).toMatch(/…/);
    const shown = `${"\\u{200b}".repeat(19)} •••• 4242`;
    expect(fleetSummary!.lines.slice(0, 3)).toEqual([...always, row(say("to"), shown)]);
  });
});

describe("changedSinceCard", () => {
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
