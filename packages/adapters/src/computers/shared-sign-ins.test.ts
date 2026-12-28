import { execFileSync } from "node:child_process";
import type { AdapterContext, CommandRequest, SandboxProvider } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { loginStaysWithBot, syncSharedSignIns } from "./shared-sign-ins.js";
import { SHARED_SIGN_INS_SCRIPT } from "./shared-sign-ins.script.js";

type Cookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
};
type Step = { bot: string; cookies: Cookie[]; instance?: string; private?: string[]; now?: number };

const LATER = 2_000_000_000;
const cookie = (name: string, value: string, extra: Partial<Cookie> = {}): Cookie => ({
  name,
  value,
  domain: ".naver.com",
  path: "/",
  expires: LATER,
  httpOnly: true,
  ...extra,
});

/** Runs each step's merge in turn on one shared state; what each browser was told to change. */
function merge(steps: Step[]): { set: string[]; removed: string[] }[] {
  const driver = `
import json, sys
script = {"__name__": "test"}
exec(sys.argv[1], script)
state, out = {}, []
for step in json.loads(sys.argv[2]):
    here, gone = script["merge"](state, step["bot"], step.get("instance", "i1"), step["cookies"],
                                 step.get("now", 1000), step.get("private", []))
    out.append({"set": [c["name"] + "=" + c["value"] for c in here], "removed": [c["name"] for c in gone]})
print(json.dumps(out))`;
  return JSON.parse(
    execFileSync("python3", ["-I", "-c", driver, SHARED_SIGN_INS_SCRIPT, JSON.stringify(steps)], {
      encoding: "utf8",
    }),
  );
}

describe("merging one bot's cookies with the shared sign-ins", () => {
  const signedIn = [cookie("AUT", "a1"), cookie("SES", "s1", { expires: -1 })];

  it("brings a sign-in to another bot, and its renewal back", () => {
    const renewed = [cookie("AUT", "a1"), cookie("SES", "s2", { expires: -1 })];
    expect(
      merge([
        { bot: "a", cookies: signedIn },
        { bot: "b", cookies: [] },
        { bot: "b", cookies: renewed },
        { bot: "a", cookies: signedIn },
      ]).map(({ set }) => set),
    ).toEqual([[], ["AUT=a1", "SES=s1"], [], ["SES=s2"]]);
  });

  it("signs out everywhere when one bot signs out", () => {
    expect(
      merge([
        { bot: "a", cookies: signedIn },
        { bot: "b", cookies: [] },
        { bot: "a", cookies: [] },
        { bot: "b", cookies: signedIn },
      ])[3],
    ).toEqual({ set: [], removed: ["AUT", "SES"] });
  });

  it("restores a session cookie a restarted browser lost", () => {
    expect(
      merge([
        { bot: "a", cookies: signedIn },
        { bot: "a", cookies: [cookie("AUT", "a1")], instance: "i2" },
      ])[1],
    ).toEqual({ set: ["SES=s1"], removed: [] });
  });

  it("does not take a reset profile for a sign-out", () => {
    expect(
      merge([
        { bot: "a", cookies: signedIn },
        { bot: "a", cookies: [], instance: "i2" },
      ])[1]?.set,
    ).toEqual(["AUT=a1", "SES=s1"]);
  });

  it("keeps the signed-in side when both visited a site", () => {
    const visited = [cookie("ID", "anonymous")];
    const member = [cookie("ID", "member"), cookie("AUT", "a1")];
    expect(
      merge([
        { bot: "a", cookies: visited },
        { bot: "b", cookies: member },
        { bot: "a", cookies: visited },
      ]).map(({ set }) => set),
    ).toEqual([[], [], ["AUT=a1", "ID=member"]]);
    expect(
      merge([
        { bot: "b", cookies: member },
        { bot: "a", cookies: visited },
      ])[1]?.set,
    ).toEqual(["AUT=a1", "ID=member"]);
  });

  it("does not sign a bot out when only the shared copy expired", () => {
    const extended = [cookie("AUT", "a1", { expires: 9000 })];
    expect(
      merge([
        { bot: "a", cookies: [cookie("AUT", "a1", { expires: 2000 })] },
        { bot: "a", cookies: extended, now: 3000 },
        { bot: "b", cookies: [], now: 3000 },
      ]).map(({ set, removed }) => [set, removed]),
    ).toEqual([
      [[], []],
      [[], []],
      [["AUT=a1"], []],
    ]);
  });

  it("never shares bank and payment sites", () => {
    const money = [
      ".kbstar.com",
      "obank.kbstar.com",
      ".wooribank.com",
      "pay.naver.com",
      ".samsungcard.com",
      ".paypal.com",
      ".ibk.co.kr",
    ].map((domain) => cookie("AUT", "m", { domain }));
    expect(
      merge([
        { bot: "a", cookies: [...money, cookie("AUT", "a1", { domain: ".shop.co.kr" })] },
        { bot: "b", cookies: [] },
      ])[1]?.set,
    ).toEqual(["AUT=a1"]);
  });

  it("keeps a private login in its own bot until that bot signs out", () => {
    expect(
      merge([
        { bot: "a", cookies: [cookie("SEEN", "v")], private: ["naver.com"] },
        { bot: "a", cookies: signedIn },
        { bot: "b", cookies: [] },
        { bot: "a", cookies: [] },
        { bot: "a", cookies: signedIn },
        { bot: "b", cookies: [] },
      ]).map(({ set }) => set),
    ).toEqual([[], [], [], [], [], ["AUT=a1", "SES=s1"]]);
  });
});

describe("syncSharedSignIns", () => {
  const context = { operationId: "o", traceId: "t", signal: AbortSignal.abort() } as AdapterContext;

  function setup({ bot = true, others = 0, codes = [0] } = {}) {
    const findFirst = vi.fn(async () => (bot ? { userId: "u", spaceId: "s" } : null));
    const requests: CommandRequest[] = [];
    const observe = vi.fn(async () => undefined);
    const sandbox = {
      observe,
      async *execute(_computer: unknown, request: CommandRequest, given: AdapterContext) {
        given.signal.throwIfAborted();
        requests.push(request);
        yield { type: "stdout", data: "{}" };
        yield { type: "exit", code: codes.shift() ?? 0 };
      },
    } as unknown as SandboxProvider;
    const prisma = {
      bot: { findFirst },
      spaceMember: { count: async () => others },
    } as unknown as PrismaClient;
    const run = (extra: object = {}, kind = "docker") =>
      syncSharedSignIns(
        { prisma, sandbox },
        {
          computer: { id: "c", botId: "b", kind, providerRef: "r" } as never,
          computerId: "computer",
          botId: "b",
          ...extra,
        },
        context,
      );
    return { run, requests, observe, findFirst };
  }

  it("shares even as a run ends with its signal aborted", async () => {
    const { run, requests } = setup();
    await expect(run({ keepHere: ["https://nid.naver.com"] })).resolves.toBe(true);
    expect(JSON.parse(requests[0]!.argv.at(-1)!)).toEqual({
      profile: expect.stringMatching(/^chromium-bot-[0-9a-f]{32}$/),
      file: expect.stringMatching(/^shared-sign-ins-[0-9a-f]{32}$/),
      private: ["nid.naver.com"],
    });
  });

  it("shares only between bots nobody but their owner can reach", async () => {
    const shared = setup({ others: 1 });
    await shared.run();
    const unreachable = setup({ bot: false });
    await unreachable.run();
    expect([...shared.requests, ...unreachable.requests]).toEqual([]);
    expect(unreachable.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          computer: { scope: "team" },
          conversationMode: "shared",
          externalConversations: { none: {} },
          messagingInstallations: { none: {} },
        }),
      }),
    );
  });

  it("starts the browser when asked, then shares", async () => {
    const { run, requests, observe } = setup({ codes: [3, 0] });
    await expect(run({ startBrowser: true })).resolves.toBe(true);
    expect(observe).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(2);
  });

  it("reports a failure without throwing", async () => {
    await expect(setup({ codes: [1] }).run()).resolves.toBe(false);
  });
});

describe("loginStaysWithBot", () => {
  it("keeps an unsaved, ask-first or bot-limited login to its bot", async () => {
    const count = vi.fn(async () => 1);
    const prisma = { vaultCredential: { count } } as unknown as PrismaClient;
    await expect(loginStaysWithBot(prisma, "s", undefined)).resolves.toBe(true);
    await expect(loginStaysWithBot(prisma, "s", { id: "v" })).resolves.toBe(false);
    expect(count).toHaveBeenCalledWith({
      where: { id: "v", policy: "allow", limits: { none: { spaceId: "s" } } },
    });
    count.mockResolvedValueOnce(0);
    await expect(loginStaysWithBot(prisma, "s", { id: "v" })).resolves.toBe(true);
  });
});
