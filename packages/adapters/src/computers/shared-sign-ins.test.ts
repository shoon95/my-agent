import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterContext, CommandRequest, SandboxProvider } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  forgetSignInsOnceShared,
  keepLoginWithBot,
  loginStaysWithBot,
  syncSharedSignIns,
} from "./shared-sign-ins.js";
import { SHARED_SIGN_INS_SCRIPT } from "./shared-sign-ins.script.js";

type Cookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
};
type Step = {
  bot: string;
  cookies: Cookie[];
  instance?: string;
  private?: string[];
  restricted?: string[];
  barred?: string[];
  now?: number;
};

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
                                 step.get("now", 1000), step.get("private", []), step.get("restricted", []), step.get("barred", []))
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

  it("does not bring a sign-out back when another bot's session was renewed meanwhile", () => {
    const renewed = [cookie("AUT", "a1"), cookie("SES", "s2", { expires: -1 })];
    const again = [cookie("AUT", "a9"), cookie("SES", "s9", { expires: -1 })];
    const steps = merge([
      { bot: "a", cookies: signedIn },
      { bot: "b", cookies: [] },
      { bot: "a", cookies: [] },
      { bot: "b", cookies: renewed },
      { bot: "a", cookies: [] },
      { bot: "b", cookies: again },
      { bot: "a", cookies: [] },
    ]);
    expect(steps[3]).toEqual({ set: [], removed: ["AUT", "SES"] });
    expect(steps[4]?.set).toEqual([]);
    expect(steps[6]?.set).toEqual(["AUT=a9", "SES=s9"]);
  });

  it("signs out everywhere even when another bot shared a renewal first", () => {
    const renewed = [cookie("AUT", "a1"), cookie("SES", "s2", { expires: -1 })];
    const steps = merge([
      { bot: "a", cookies: signedIn },
      { bot: "b", cookies: [] },
      { bot: "b", cookies: renewed },
      { bot: "a", cookies: [cookie("VISITOR", "v")] },
      { bot: "b", cookies: renewed },
    ]);
    expect(steps[3]?.set).toEqual([]);
    expect(steps[4]?.removed).toEqual(["AUT", "SES"]);
  });

  it("takes a renewed login when this browser's copy only expired", () => {
    expect(
      merge([
        { bot: "a", cookies: [cookie("AUT", "a1", { expires: 2000 })] },
        { bot: "b", cookies: [] },
        { bot: "b", cookies: [cookie("AUT", "a1", { expires: 9000 })] },
        { bot: "a", cookies: [], now: 3000 },
      ])[3]?.set,
    ).toEqual(["AUT=a1"]);
  });

  it("keeps a renewed login when the shared copy expired", () => {
    const short = [cookie("AUT", "a1", { expires: 2000 })];
    const steps = merge([
      { bot: "a", cookies: short },
      { bot: "b", cookies: [] },
      { bot: "b", cookies: signedIn, now: 3000 },
      { bot: "a", cookies: [], now: 3000 },
    ]);
    expect(steps[2]?.removed).toEqual([]);
    expect(steps[3]?.set).toEqual(["AUT=a1", "SES=s1"]);
    const until = (expires: number) => [cookie("AUT", "a1", { expires })];
    const each = merge([
      { bot: "a", cookies: until(2000) },
      { bot: "b", cookies: [] },
      { bot: "a", cookies: until(3000) },
      { bot: "b", cookies: until(4000), now: 3500 },
    ]);
    expect(each[3]?.removed).toEqual([]);
  });

  it("takes a login back from a bot its owner no longer allows it", () => {
    const limit = { restricted: ["naver.com"] };
    const own = [cookie("AUT", "a1", { expires: LATER + 9 }), cookie("SES", "own")];
    expect(
      merge([
        { bot: "a", cookies: signedIn },
        { bot: "b", cookies: [] },
        { bot: "b", cookies: signedIn, ...limit },
        { bot: "b", cookies: signedIn, ...limit, barred: ["naver.com"] },
        { bot: "b", cookies: signedIn, ...limit, barred: ["naver.com"] },
        // Signed in again by itself: only what it was given goes.
        { bot: "b", cookies: own, ...limit, private: ["naver.com"] },
        { bot: "b", cookies: own, ...limit, barred: ["naver.com"] },
      ]).map(({ removed }) => removed),
    ).toEqual([[], [], [], ["AUT", "SES"], ["AUT", "SES"], [], ["AUT"]]);
  });

  it("keeps a login whose limit was lifted, but not one another account has since replaced", () => {
    const other = [cookie("AUT", "z9", { expires: 2000 })];
    const old = [cookie("AUT", "a1")];
    const last = (between: Step[], ours = old) =>
      merge([
        { bot: "a", cookies: old },
        { bot: "b", cookies: [] },
        ...between,
        { bot: "b", cookies: ours, now: 40 * 86400 },
      ]).at(-1)?.removed;
    expect(last([{ bot: "a", cookies: old, restricted: ["naver.com"] }])).toEqual([]);
    const replaced = [
      { bot: "a", cookies: [] },
      { bot: "a", cookies: other },
    ];
    expect(last(replaced)).toEqual(["AUT"]);
    // Nor when this bot's own copy was renewed meanwhile, however long ago the other signed out.
    const renewed = [cookie("AUT", "a1", { expires: LATER + 9 })];
    expect(last(replaced, renewed)).toEqual(["AUT"]);
    expect(last([{ bot: "a", cookies: [] }], renewed)).toEqual(["AUT"]);
    expect(last([...replaced, { bot: "a", cookies: other, restricted: ["naver.com"] }])).toEqual([
      "AUT",
    ]);
  });

  it("leaves out a login its owner limits, even one signed in to before", () => {
    const restricted = ["naver.com"];
    expect(
      merge([
        { bot: "a", cookies: signedIn },
        { bot: "b", cookies: [], restricted },
        { bot: "a", cookies: signedIn },
        { bot: "a", cookies: signedIn, restricted },
        { bot: "b", cookies: [], restricted },
      ]).flatMap(({ set, removed }) => [...set, ...removed]),
    ).toEqual([]);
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
      ".truefriend.com",
      "www.hometax.go.kr",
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

  it("keeps a private login whose code is still being asked for", () => {
    expect(
      merge([
        { bot: "a", cookies: [], private: ["naver.com"] },
        { bot: "a", cookies: [] },
        { bot: "a", cookies: signedIn },
        { bot: "b", cookies: [] },
      ])[3]?.set,
    ).toEqual([]);
  });

  it("forgets every shared cookie but not which sites stay private", () => {
    const home = mkdtempSync(join(tmpdir(), "sign-ins-"));
    try {
      mkdirSync(join(home, ".browser-profiles"));
      const driver = `
import json, sys
script = {"__name__": "test"}
exec(sys.argv[1], script)
file = ".browser-profiles/shared-sign-ins-" + "a" * 32
script["save"](file, {"cookies": {"k": {"value": "v"}},
                      "profiles": {"p": {"seen": {"k": "d"}, "private": {"x.com": True}}}})
sys.argv = ["", json.dumps({"forget": True})]
script["main"]()
print(json.dumps(script["load"](file)))`;
      const left = execFileSync("python3", ["-I", "-c", driver, SHARED_SIGN_INS_SCRIPT], {
        cwd: home,
        encoding: "utf8",
      });
      expect(JSON.parse(left)).toEqual({ profiles: { p: { private: { "x.com": true } } } });
    } finally {
      rmSync(home, { recursive: true });
    }
  });
});

describe("syncSharedSignIns", () => {
  const context = { operationId: "o", traceId: "t", signal: AbortSignal.abort() } as AdapterContext;

  function setup({ bot = true, others = 0, codes = [0], open = 0 } = {}) {
    const findFirst = vi.fn(async () => (bot ? { userId: "u", spaceId: "s" } : null));
    const limited = [
      {
        origin: "https://only.example.com",
        alsoOn: ["https://other.example"],
        policy: "allow",
        limits: [{}],
        bots: [],
      },
      { origin: "https://asks.example.org", policy: "ask", alsoOn: [], limits: [], bots: [] },
      { origin: "https://off.example.net", policy: "off", alsoOn: [], limits: [], bots: [] },
    ];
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
      vaultCredential: { count: async () => open, findMany: async () => limited },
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
    const computer = { id: "c", botId: "b", kind: "docker", providerRef: "r" } as never;
    const live = { ...context, signal: new AbortController().signal };
    const forget = () =>
      forgetSignInsOnceShared({ prisma, sandbox }, computer, { spaceId: "s", userId: "u" }, live);
    const keep = () =>
      keepLoginWithBot(
        { prisma, sandbox },
        { spaceId: "s", used: { id: "v" }, sites: ["https://nid.naver.com"] },
        async () => ({ computer, computerId: "computer", botId: "b" }),
        context,
      );
    return { run, forget, keep, requests, observe, findFirst };
  }

  it("shares even as a run ends with its signal aborted", async () => {
    const { run, requests } = setup();
    await expect(run({ keepHere: ["https://nid.naver.com"] })).resolves.toBe(true);
    expect(JSON.parse(requests[0]!.argv.at(-1)!)).toEqual({
      profile: expect.stringMatching(/^chromium-bot-[0-9a-f]{32}$/),
      file: expect.stringMatching(/^shared-sign-ins-[0-9a-f]{32}$/),
      private: ["nid.naver.com"],
      restricted: ["only.example.com", "other.example", "asks.example.org", "off.example.net"],
      barred: ["only.example.com", "other.example", "off.example.net"],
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

  it("forgets the shared sign-ins once someone else is in the Space", async () => {
    const alone = setup();
    await alone.forget();
    expect(alone.requests).toEqual([]);
    const joined = setup({ others: 1 });
    await joined.forget();
    expect(JSON.parse(joined.requests[0]!.argv.at(-1)!)).toEqual({ forget: true });
    await expect(setup({ others: 1, codes: [1] }).forget()).rejects.toThrow("Try again");
    const withoutPython = setup({ others: 1, codes: [127, 0] });
    await withoutPython.forget();
    expect(withoutPython.requests[1]!.argv[2]).toContain(
      "rm -f .browser-profiles/shared-sign-ins-",
    );
  });

  it("types a private login only once it is recorded, and an open one without a record", async () => {
    const recorded = setup();
    await expect(recorded.keep()).resolves.toBeUndefined();
    expect(recorded.requests).toHaveLength(1);
    await expect(setup({ codes: [1] }).keep()).resolves.toEqual({
      error: expect.stringContaining("nothing was typed"),
    });
    const open = setup({ open: 1, codes: [1] });
    await expect(open.keep()).resolves.toBeUndefined();
    expect(open.requests).toEqual([]);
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
