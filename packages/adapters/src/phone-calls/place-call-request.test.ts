import type { CallingCode } from "@rakazo/core";
import { joinWords, say } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import { selectBuiltinToolsForRun } from "../runs/tools/run-tool-selection.js";
import { phoneCallTools, preparePlaceCall } from "../runs/tools/run-tools-phone-calls.js";
import { callAgentInstructions } from "./call-agent.prompt.js";
import { placeCallTool } from "./place-call.tool-definition.js";
import type { PlaceCallInput } from "./place-call-request.js";
import { canonicalPlaceCall, placeCallCardSummary } from "./place-call-request.js";
import { configuredPhoneCalls } from "./telephony-provider.js";

const KOREA: CallingCode[] = ["82"];
const request = { name: "Corner Bistro", goal: "Book a table for two at 7pm" };

function canonical(args: Record<string, unknown>, codes: CallingCode[]): PlaceCallInput {
  const input = canonicalPlaceCall({ ...request, ...args }, codes);
  if ("error" in input) throw new Error(input.error);
  return input;
}

function card(to: string, codes: CallingCode[], minutes: number, newLine: boolean) {
  const summary = placeCallCardSummary(canonical({ to }, codes), [], minutes, newLine);
  return { ...summary, lines: joinWords(summary.lines, "\n").text.split("\n") };
}

describe("a call to South Korea", () => {
  it("speaks Korean unless the bot set a language", () => {
    const input = canonical({ to: "02-2000-0000" }, KOREA);
    expect(input).toMatchObject({ to: "+82220000000", language: "Korean" });
    expect(canonical(input, KOREA)).toEqual(input);
    expect(canonical({ to: "02-2000-0000", language: "English" }, KOREA).language).toBe("English");
    expect(canonical({ to: "+1 415 555 0100" }, ["1", "82"])).not.toHaveProperty("language");
  });

  it("shows the country, the number as Koreans write it and the cost on the approval card", () => {
    expect(card("+82 2-2000-0000", KOREA, 5, false)).toEqual({
      title: say("call", "Corner Bistro", "02-2000-0000"),
      lines: [
        "Calls South Korea. International rates may apply.",
        "Goal: Book a table for two at 7pm",
        "Language: Korean",
        "Says it is an AI assistant calling for you. The call is transcribed.",
        "Hangs up after 5 minutes at most.",
      ],
      onceOnly: true,
    });
    const nationwide = placeCallCardSummary(canonical({ to: "1588-0000" }, KOREA), [], 5, false);
    expect(nationwide.lines.slice(0, 2)).toEqual([say("callsKorea"), say("nationwide")]);
  });

  it("opens in Korean as an AI whose call is transcribed, and hangs up when that is unwelcome", () => {
    const briefing = { userName: "Sam", toLabel: "Bistro", goal: "Book a table", facts: [] };
    const call = { ...briefing, toNumber: "+82220000000", language: "Korean" };
    const korean = callAgentInstructions(call);
    expect(korean).toContain(
      "Sam님을 대신해 전화드린 인공지능 비서입니다. 이 통화 내용은 글로 기록됩니다.",
    );
    expect(korean).toMatch(/do not want to talk to an AI or to be transcribed.* call end_call/);
    const english = callAgentInstructions({ ...call, language: "English" });
    expect(english).not.toContain("안녕하세요");
    expect(english).toMatch(/do not want to talk to an AI or to be transcribed.* call end_call/);
    const unnamed = callAgentInstructions({ ...call, userName: "the person I work for" });
    expect(unnamed).toContain("안녕하세요. 고객님을 대신해");
    const american = callAgentInstructions({ ...briefing, toNumber: "+14155550100" });
    expect(american).not.toMatch(/Korean|do not want to talk to an AI/);
  });
});

describe("a call to the US or Canada", () => {
  it("keeps its approval card", () => {
    expect(card("(415) 555-0100", ["1"], 60, true)).toEqual({
      title: say("call", "Corner Bistro", "(415) 555-0100"),
      lines: [
        "Goal: Book a table for two at 7pm",
        "Says it is an AI assistant calling for you. The call is transcribed.",
        "Hangs up after 60 minutes at most.",
        "Sets up a phone number for your calls.",
      ],
      onceOnly: true,
    });
  });

  it("asks about the name as it is, backslashes included", () => {
    const input = { ...canonical({ to: "(415) 555-0100" }, ["1"]), name: "a\\_b" };
    const { title } = placeCallCardSummary(input, [], 60, false);
    expect(title).toEqual(say("call", "a\\\\_b", "(415) 555-0100"));
  });
});

describe("place_call", () => {
  it("asks for and calls only numbers in the countries the deployment allows", async () => {
    const place = vi.fn(async () => ({ ok: true }));
    const ctx = (callingCodes: CallingCode[]) =>
      ({
        secrets: [],
        deps: {
          phoneCalls: {
            callingCodes,
            limits: { maxCallMinutes: 5 },
            needsLine: async () => false,
            place,
          },
        },
        run: { id: "run", userId: "user", spaceId: "space" },
        bot: { id: "bot" },
        thread: { id: "thread" },
      }) as unknown as RunContext;
    const args = { ...request, to: "02-2000-0000" };
    expect(await preparePlaceCall(ctx(["1"]), args)).toHaveProperty("error");
    const prepared = await preparePlaceCall(ctx(KOREA), args);
    if ("error" in prepared) throw new Error(prepared.error);
    const call = { args: prepared.args, effectKey: "key", finish: (result: unknown) => result };
    const run = (codes: CallingCode[]) =>
      phoneCallTools.place_call!(ctx(codes), call as never) as unknown;
    // The country was turned off between the approval card and the answer.
    expect(await run(["1"])).toHaveProperty("error");
    expect(place).not.toHaveBeenCalled();
    expect(await run(KOREA)).toEqual({ ok: true });
    expect(place.mock.calls[0]?.slice(1, 2)).toEqual([prepared.args]);
  });

  it("is offered with the deployment's countries in its description", () => {
    const offered = (callingCodes?: CallingCode[]) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: true,
        groupId: null,
        trigger: "user",
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
        placeCallsEnabled: true,
        callingCodes,
      }).find((tool) => tool.name === "place_call");
    expect(offered()).toEqual(placeCallTool());
    expect(offered(KOREA)).toEqual(placeCallTool(KOREA));
  });

  it("names only the countries the deployment allows", () => {
    expect(JSON.stringify(placeCallTool())).not.toMatch(/Korea/);
    expect(placeCallTool(["1"])).toEqual(placeCallTool());
    expect(placeCallTool().description).toContain("Only US and Canadian numbers.");
    expect(placeCallTool(KOREA).description).toContain("Only South Korean numbers.");
    const both = placeCallTool(["1", "82"]);
    expect(both.description).toContain("Only US, Canadian and South Korean numbers.");
    expect(JSON.stringify(both.inputSchema)).toContain("US and Canadian numbers need +1");
  });
});

describe("TELEPHONY_COUNTRIES", () => {
  const configured = (countries?: string) =>
    configuredPhoneCalls({} as Parameters<typeof configuredPhoneCalls>[0], {
      TELEPHONY_PROVIDER: "emulator",
      API_URL: "http://127.0.0.1:3110",
      TELEPHONY_COUNTRIES: countries,
    });

  it("sets where bots can call and stops the server on a country it does not know", async () => {
    expect((await configured())?.callingCodes).toEqual(["1"]);
    expect((await configured("KR"))?.callingCodes).toEqual(["82"]);
    await expect(configured("KR,XX")).rejects.toThrow("TELEPHONY_COUNTRIES: unknown XX");
  });
});
