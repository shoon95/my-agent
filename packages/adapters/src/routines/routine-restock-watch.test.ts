import type { RestockObservation, RoutineWatch, RoutineWatchState } from "@rakazo/contracts";
import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compareRestockObservation, modelSafeWatchState } from "./routine-restock-watch.js";
import type {
  RoutineWatchDeps,
  RoutineWatchTarget,
  RoutineWatchTickDeps,
} from "./routine-watch.js";
import {
  checkRoutineWatch,
  describeRoutineWatch,
  RoutineWatchError,
  RoutineWatchRetry,
  tickRoutineWatch,
} from "./routine-watch.js";
import { ROUTINE_RESTOCK_NOTE_START, ROUTINE_WATCH_NOTE_START } from "./routine-watch.prompt.js";

const now = new Date("2026-03-01T12:00:00Z");
const publicResolver = async () => [{ address: "203.0.113.10", family: 4 as const }];
const URL_WITH_TOKEN = "https://shop.example.com/item?token=fake-secret";

const page = (availability: string, price = "199.00") =>
  `<script type="application/ld+json">${JSON.stringify({
    "@type": "Product",
    name: "Trail Shoe",
    offers: { availability: `https://schema.org/${availability}`, price, priceCurrency: "USD" },
  })}</script>`;

function setup(body = page("OutOfStock"), status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => new Response(body, { status, headers: { "content-type": "text/html" } }),
  );
  const deps = { http: { fetch, resolveHostname: publicResolver } } as unknown as RoutineWatchDeps;
  const routine: RoutineWatchTarget = {
    id: "routine-1",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    watch: { kind: "restock", url: URL_WITH_TOKEN },
    watchState: null,
  };
  return { deps, routine, fetch };
}

const seen = (availability: RestockObservation["availability"], price?: string) => ({
  availability,
  productName: "Trail Shoe",
  ...(price ? { price } : {}),
});

describe("compareRestockObservation", () => {
  function run(...observations: RestockObservation[]) {
    let previous: RoutineWatchState | null = null;
    return observations.map((observation) => {
      const result = compareRestockObservation(previous, observation, now);
      previous = result.state;
      return result;
    });
  }

  it("records the first check as a baseline, even when the item is in stock", () => {
    const [first] = run(seen("available"));
    expect(first).toMatchObject({
      changed: false,
      state: { outcome: "baseline", restock: { lastKnownAvailability: "available" } },
    });
  });

  it("runs once when an out-of-stock item is available again", () => {
    const results = run(seen("unavailable"), seen("available", "USD 199"), seen("available"));
    expect(results.map((result) => result.changed)).toEqual([false, true, false]);
    expect(results[1]?.state.detail).toBe('"Trail Shoe" is back in stock.\nPrice: USD 199');
    expect(results[2]?.state).toMatchObject({ outcome: "unchanged", detail: null });
  });

  it.each([
    ["a price change while in stock", ["available", "available"]],
    ["going out of stock", ["available", "unavailable"]],
    ["a check that cannot tell between two in stock", ["available", "unknown", "available"]],
  ] as const)("never runs for %s", (_name, steps) => {
    const results = run(...steps.map((step, index) => seen(step, `USD ${index}`)));
    expect(results.some((result) => result.changed)).toBe(false);
  });

  it("runs after an unknown check between out of stock and available", () => {
    const results = run(seen("unavailable"), seen("unknown"), seen("available"));
    expect(results.map((result) => result.changed)).toEqual([false, false, true]);
    expect(results[1]?.state.restock?.lastKnownAvailability).toBe("unavailable");
  });

  it("re-arms when an item sells out again", () => {
    const results = run(
      seen("unavailable"),
      seen("available"),
      seen("unavailable"),
      seen("available"),
    );
    expect(results.map((result) => result.changed)).toEqual([false, true, false, true]);
  });

  it("pauses a page whose stock it has never read on the third check in a row", () => {
    expect(run(seen("unknown"), seen("unknown")).at(-1)?.state.restock?.unknownChecks).toBe(2);
    expect(() => run(seen("unknown"), seen("unknown"), seen("unknown"))).toThrow(
      new RoutineWatchError("Could not read product availability from this page."),
    );
    const paused: RoutineWatchState = {
      checkedAt: now.toISOString(),
      outcome: "failed",
      fingerprint: null,
      detail: "Could not read product availability from this page.",
      restock: { availability: "unknown", unknownChecks: 2 },
    };
    // A resumed watch gets its tries again.
    expect(
      compareRestockObservation(paused, seen("unknown"), now).state.restock?.unknownChecks,
    ).toBe(1);
  });

  it("never pauses on unreadable checks once it has read the stock", () => {
    const results = run(
      seen("unavailable"),
      seen("unknown"),
      seen("unknown"),
      seen("unknown"),
      seen("available"),
    );
    expect(results.map((result) => result.changed)).toEqual([false, false, false, false, true]);
    expect(results.some((result) => result.state.restock?.unknownChecks !== undefined)).toBe(false);
  });

  it("fingerprints the same observation the same way", () => {
    const [a] = run(seen("available", "USD 1"));
    const [b] = run({ price: "USD 1", productName: "Trail Shoe", availability: "available" });
    expect(a?.state.fingerprint).toBe(b?.state.fingerprint);
  });
});

describe("restock watches", () => {
  let sink: ReturnType<typeof createTestSink>;
  beforeEach(() => {
    sink = createTestSink();
    installLogger(createLogger({ service: "rakazo-worker", sinks: [sink] }));
  });

  it("names the watch without its address", () => {
    expect(describeRoutineWatch({ kind: "restock", url: URL_WITH_TOKEN } as never)).toBe(
      "product restock",
    );
    expect(
      describeRoutineWatch({ kind: "restock", url: URL_WITH_TOKEN, variant: "Blue / M" } as never),
    ).toBe("product restock (Blue / M)");
  });

  it("reads the product page with a plain GET and no credentials", async () => {
    const { deps, routine, fetch } = setup();
    const baseline = await checkRoutineWatch(deps, routine, now);
    expect(baseline).toMatchObject({
      changed: false,
      state: {
        outcome: "baseline",
        restock: {
          availability: "unavailable",
          lastKnownAvailability: "unavailable",
          productName: "Trail Shoe",
          price: "USD 199.00",
        },
      },
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(URL_WITH_TOKEN);
    const headers = new Headers(init?.headers);
    expect(headers.get("accept")).toBe("text/html,application/xhtml+xml,application/json;q=0.9");
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("cookie")).toBe(false);
    fetch.mockImplementationOnce(async () => new Response(page("InStock")));
    expect(
      await checkRoutineWatch(deps, { ...routine, watchState: baseline.state }, now),
    ).toMatchObject({ changed: true, state: { outcome: "changed" } });
  });

  it("follows a redirect within the approved site, and refuses one to another site", async () => {
    const { deps, routine, fetch } = setup();
    const moved = (location: string) => new Response(null, { status: 301, headers: { location } });
    fetch.mockImplementationOnce(async () => moved("https://www.shop.example.com/item-canonical"));
    const followed = await checkRoutineWatch(deps, routine, now);
    expect(followed.state.restock?.availability).toBe("unavailable");
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      URL_WITH_TOKEN,
      "https://www.shop.example.com/item-canonical",
    ]);
    fetch.mockClear();
    fetch.mockImplementationOnce(async () =>
      moved("https://elsewhere.example.net/?token=fake-secret"),
    );
    const refused = await checkRoutineWatch(deps, routine, now).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(RoutineWatchError);
    expect((refused as Error).message).toBe("Could not check the product page.");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("refuses a redirect that drops to plain HTTP on the same site", async () => {
    const { deps, routine, fetch } = setup();
    fetch.mockImplementationOnce(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://shop.example.com:443/item" },
        }),
    );
    const refused = await checkRoutineWatch(deps, routine, now).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(RoutineWatchError);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    [503, RoutineWatchRetry],
    [429, RoutineWatchRetry],
    [408, RoutineWatchRetry],
    [404, RoutineWatchError],
  ])("treats status %i as %o", async (status, kind) => {
    const { deps, routine } = setup("gone", status);
    const failure = checkRoutineWatch(deps, routine, now);
    await expect(failure).rejects.toBeInstanceOf(kind);
    await expect(failure).rejects.toThrow(`Product page check returned status ${status}.`);
  });

  it("refuses a private destination and keeps the address out of errors and logs", async () => {
    const { deps, routine, fetch } = setup();
    (deps.http as { resolveHostname: unknown }).resolveHostname = async () => [
      { address: "10.0.0.5", family: 4 },
    ];
    const refused = await checkRoutineWatch(deps, routine, now).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(RoutineWatchError);
    expect(fetch).not.toHaveBeenCalled();
    deps.http = { fetch, resolveHostname: publicResolver };
    fetch.mockRejectedValueOnce(new TypeError(`fetch failed for ${URL_WITH_TOKEN}`));
    const failed = await checkRoutineWatch(deps, routine, now).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(RoutineWatchRetry);
    for (const error of [refused, failed])
      expect(String((error as Error).message)).not.toContain("fake-secret");
    const events = sink.events.filter((entry) => entry.message === "routine.restock_check_failed");
    expect(events.map((event) => event["http.failure.kind"])).toEqual([
      "destination_refused",
      "transport",
    ]);
    expect(JSON.stringify(sink.events)).not.toContain("fake-secret");
  });
});

describe("price watches", () => {
  const watch = {
    kind: "restock",
    url: URL_WITH_TOKEN,
    maxPrice: { amount: 50_000, currency: "krw" },
  };
  const won = (price: unknown, availability = "InStock", priceCurrency = "KRW") =>
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "Product",
      name: "Trail Shoe",
      offers: { availability: `https://schema.org/${availability}`, price, priceCurrency },
    })}</script>`;

  /** Checks one page after another, each from the state the last one left. */
  async function checks(...pages: string[]) {
    const { deps, routine, fetch } = setup();
    const outcomes: ReturnType<typeof compareRestockObservation>[] = [];
    for (const body of pages) {
      fetch.mockImplementationOnce(async () => new Response(body));
      const watchState = outcomes.at(-1)?.state ?? null;
      outcomes.push(await checkRoutineWatch(deps, { ...routine, watch, watchState }, now));
    }
    return outcomes;
  }

  const nothing = "<html><body>Trail Shoe</body></html>";
  const soldOut = (price: number) => won(price, "OutOfStock");
  const dollars = won("35.00", "InStock", "USD");

  it.each([
    [
      "each time the price comes down",
      [won(60_000), won(45_000), won(60_000), won(50_000)],
      "0101",
    ],
    ["once while it stays there", [won(50_001), won(50_000), won(49_000), won(45_000)], "0100"],
    ["at once when it is there at first", [won(45_000), won(45_000)], "10"],
    ["when stock is unknown", [won(60_000, "Ask"), won(45_000, "Ask")], "01"],
    ["when it is back in stock at the price", [won(60_000), soldOut(45_000), won(45_000)], "001"],
    ["once across selling out", [won(45_000), soldOut(60_000), won(45_000)], "100"],
    ["once across unread prices", [won(45_000), nothing, dollars, won(45_000)], "1000"],
    ["after unread prices", [won(60_000), dollars, nothing, won(45_000)], "0001"],
    ["never for a sold-out item", [soldOut(45_000), soldOut(60_000), soldOut(45_000)], "000"],
    ["never for a restock above it", [soldOut(60_000), won(60_000)], "00"],
  ])("runs %s", async (_name, pages, runs) => {
    const outcomes = await checks(...pages);
    expect(outcomes.map((outcome) => Number(outcome.changed)).join("")).toBe(runs);
  });

  it("runs at most every other check, however the price swings", async () => {
    const pages = Array.from({ length: 40 }, (_, index) => won(index % 2 ? 60_000 : 45_000));
    const runs = (await checks(...pages)).filter((outcome) => outcome.changed);
    expect(runs).toHaveLength(20);
    const still = (await checks(...Array(40).fill(won(45_000)))).filter(({ changed }) => changed);
    expect(still).toHaveLength(1);
  });

  it.each([
    ["the page names no selling price", nothing],
    ["it is in USD, not KRW", dollars],
    ["the page does not give it as one amount with its currency", won("월 4,075원")],
  ])("pauses on the third check in a row that cannot compare: %s", async (reason, body) => {
    const [first, second] = await checks(body, body);
    expect(second?.state).toMatchObject({ outcome: "unchanged", restock: { unknownChecks: 2 } });
    expect(first?.state.restock).not.toHaveProperty("priceMet");
    const failure = checks(body, body, body);
    await expect(failure).rejects.toBeInstanceOf(RoutineWatchError);
    await expect(failure).rejects.toThrow(`Could not compare the price on this page: ${reason}.`);
    // A price it has compared before may come back, so it keeps checking.
    await expect(checks(won(60_000), body, body, body)).rejects.toBeInstanceOf(RoutineWatchRetry);
    // A sold-out item needs no price, so it starts the count over.
    expect(await checks(body, body, soldOut(0), body, body)).toHaveLength(5);
  });

  it("says what the item sells for now, and lists it without the page's text", async () => {
    const [seen] = await checks(won("45000.00"));
    expect(seen?.state.detail).toBe(
      '"Trail Shoe" is now ₩45,000, at or below the ₩50,000 asked for.',
    );
    expect(modelSafeWatchState(seen!.state)?.restock).toEqual({
      availability: "available",
      lastKnownAvailability: "available",
      price: "₩45,000",
      priceMet: true,
    });
    const [unsure] = await checks(won(45_000, "Ask"));
    expect(unsure?.state.detail).toMatch(/\nThe page does not say whether it is in stock\.$/);
  });
});

describe("restock watch ticks", () => {
  const scheduledAt = new Date(Date.now() - 1_000);
  const target = { threadId: "thread-1", botId: "bot-1" };
  const lastSeen: RoutineWatchState = {
    checkedAt: "2026-03-01T11:00:00.000Z",
    outcome: "unchanged",
    fingerprint: "last",
    detail: null,
    restock: { availability: "unavailable", lastKnownAvailability: "unavailable" },
  };

  function tick(
    status: number,
    body = "",
    watchState: RoutineWatchState = lastSeen,
    more: Partial<RoutineWatch> = {},
  ) {
    const updateMany = vi.fn(async (_args: { data: Record<string, unknown> }) => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 0),
      thread: { update: vi.fn(async () => ({ nextMessageSeq: 1, nextEventSeq: 1 })) },
      message: { create: vi.fn(async ({ data }: { data: object }) => ({ id: "m1", ...data })) },
      event: { create: vi.fn(async () => ({ seq: 1 })) },
    };
    const deps = {
      prisma: {
        routine: { updateMany },
        $transaction: vi.fn(async (work: (client: unknown) => unknown) => work(tx)),
      },
      events: { notify: vi.fn(async () => undefined) },
      jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) },
      http: {
        fetch: async () => new Response(body, { status }),
        resolveHostname: publicResolver,
      },
    } as unknown as RoutineWatchTickDeps;
    const routine = {
      id: "routine-1",
      spaceId: "space-1",
      userId: "user-1",
      botId: "bot-1",
      name: "Shoe restock",
      watch: { kind: "restock", url: URL_WITH_TOKEN, everyMinutes: 15, ...more },
      watchState,
    };
    return { run: () => tickRoutineWatch(deps, routine, target, scheduledAt), updateMany, tx };
  }

  it.each([
    [503, "retrying"],
    [404, "paused"],
  ])("keeps the last known stock when a check fails with %i (%s)", async (status) => {
    const { run, updateMany } = tick(status);
    expect(await run()).toEqual({ run: false });
    expect(updateMany.mock.calls[0]?.[0].data.watchState).toMatchObject({
      outcome: "failed",
      restock: lastSeen.restock,
    });
  });

  it("pauses with a reason when the page's stock still cannot be read", async () => {
    const unread: RoutineWatchState = {
      ...lastSeen,
      restock: { availability: "unknown", unknownChecks: 2 },
    };
    const { run, updateMany, tx } = tick(200, "<html><body>Trail Shoe</body></html>", unread);
    expect(await run()).toEqual({ run: false });
    expect(updateMany.mock.calls[0]?.[0].data).toMatchObject({
      active: false,
      watchState: {
        outcome: "failed",
        detail: "Could not read product availability from this page.",
      },
    });
    expect(JSON.stringify(tx.message.create.mock.calls[0]?.[0])).toContain(
      "I paused the **Shoe restock** routine because its change check failed: Could not read product availability from this page.",
    );
  });

  it("runs with a restock note, so the run starts tainted", async () => {
    const { run } = tick(200, page("InStock"));
    const result = await run();
    expect(result).toMatchObject({ run: true, state: { outcome: "changed" } });
    if (!result.run) return;
    expect(result.note.startsWith(`${ROUTINE_RESTOCK_NOTE_START}).\n`)).toBe(true);
    expect(result.note.startsWith(ROUTINE_WATCH_NOTE_START)).toBe(true);
    expect(result.note).toContain('"Trail Shoe" is back in stock.');
    expect(result.note).not.toContain("fake-secret");
  });

  it("starts a price run tainted too, and says once why a price stays unread", async () => {
    const maxPrice = { amount: 20_000, currency: "usd" as const };
    const result = await tick(200, page("InStock"), lastSeen, { maxPrice }).run();
    if (!result.run) throw new Error("expected a run");
    expect(result.note.startsWith(`${ROUTINE_RESTOCK_NOTE_START} or price).\n`)).toBe(true);
    expect(result.note).toContain("is now $199.00, at or below the $200.00 asked for.");

    const restock = { availability: "available" as const, priceMet: false, unknownChecks: 2 };
    const unread = { ...lastSeen, restock };
    const first = tick(200, page("InStock", ""), unread, { maxPrice });
    expect(await first.run()).toEqual({ run: false });
    const { data } = first.updateMany.mock.calls[0]![0];
    expect(data).toMatchObject({ watchState: { outcome: "failed", retrying: true, restock } });
    expect(data).not.toHaveProperty("active");
    expect(JSON.stringify(first.tx.message.create.mock.calls)).toContain(
      "price check failed: Could not compare the price on this page: the page names no selling price. I'll keep checking.",
    );
    const next = tick(200, page("InStock", ""), data.watchState as RoutineWatchState, { maxPrice });
    expect(await next.run()).toEqual({ run: false });
    expect(next.tx.message.create).not.toHaveBeenCalled();
  });
});
