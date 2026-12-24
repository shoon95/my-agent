import { i18n } from "@lingui/core";
import type { Routine } from "@rakazo/contracts";
import { ROUTINE_DEFAULT_NAME, ROUTINE_DEFAULT_PROMPT } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  draftStateFromRoutine,
  emptyRoutineDraftState,
  emptyWatchDraft,
  eventFiltersFromDraft,
  routineDefaults,
  watchFromDraft,
  watchPriceFromDraft,
  withoutMessageTrigger,
} from "./routine-draft";

i18n.loadAndActivate({ locale: "en", messages: {} });

describe("watchFromDraft", () => {
  it("splits paths by line and drops blanks", () => {
    const result = watchFromDraft({ ...emptyWatchDraft(), paths: " inbox/ \n\nreports/a.csv\n" });
    expect(result).toEqual({
      watch: { kind: "files", everyMinutes: 15, loud: false, paths: ["inbox/", "reports/a.csv"] },
    });
  });

  it("parses tool arguments as a JSON object", () => {
    const draft = { ...emptyWatchDraft(), kind: "tool" as const, tool: "brain_changed" };
    expect(watchFromDraft({ ...draft, args: '{"limit":1}' })).toMatchObject({
      watch: { tool: "brain_changed", args: { limit: 1 } },
    });
    expect(watchFromDraft({ ...draft, args: "[1]" })).toHaveProperty("error");
    expect(watchFromDraft({ ...draft, args: "{nope" })).toHaveProperty("error");
  });

  it("reads tracked fields as a comma list, only for a command or tool", () => {
    const tool = {
      ...emptyWatchDraft(),
      kind: "tool" as const,
      tool: "list_tasks",
      track: " id, date_updated ,",
    };
    expect(watchFromDraft(tool)).toMatchObject({ watch: { track: ["id", "date_updated"] } });
    expect(watchFromDraft({ ...tool, track: "" })).not.toHaveProperty("watch.track");
    const files = { ...emptyWatchDraft(), paths: "inbox/", track: "id" };
    expect(watchFromDraft(files)).not.toHaveProperty("watch.track");
  });

  it("refuses an empty watch", () => {
    expect(watchFromDraft(emptyWatchDraft())).toHaveProperty("error");
    expect(watchFromDraft({ ...emptyWatchDraft(), kind: "command" })).toHaveProperty("error");
  });
});

it("saves an HTTPS watch with its URL and tracked fields", () => {
  expect(
    watchFromDraft({
      ...emptyWatchDraft(),
      kind: "http",
      url: " https://example.com/status ",
      track: "id, updatedAt",
    }),
  ).toEqual({
    watch: {
      kind: "http",
      url: "https://example.com/status",
      track: ["id", "updatedAt"],
      everyMinutes: 15,
      loud: false,
    },
  });
  expect(
    watchFromDraft({ ...emptyWatchDraft(), kind: "http", url: "http://localhost" }),
  ).toHaveProperty("error");
});

it("keeps a product watch's price, and says so when it has none", () => {
  const maxPrice = { amount: 50_000, currency: "krw" as const };
  const watch = { kind: "restock" as const, url: "https://shop.example.test/cup", maxPrice };
  const saved = { ...watch, everyMinutes: 15, loud: false };
  const { watch: draft } = draftStateFromRoutine({ crons: [], watch: saved } as unknown as Routine);
  expect(watchFromDraft({ ...draft!, everyMinutes: 60 })).toEqual({
    watch: { ...saved, everyMinutes: 60 },
  });
  // A watch added in its place says it has none, or the server would keep the last one's.
  const added = { ...emptyWatchDraft(), kind: "restock" as const, url: watch.url };
  expect(watchFromDraft(added)).toHaveProperty("watch.maxPrice", null);
  const { maxPrice: _none, ...plain } = saved;
  const stock = draftStateFromRoutine({ crons: [], watch: plain } as unknown as Routine);
  expect(watchFromDraft(stock.watch!)).toHaveProperty("watch.maxPrice", null);
});

it.each([
  ["45000", "krw", 45_000],
  [" 45,000 ", "krw", 45_000],
  ["12.50", "usd", 1_250],
  ["1.234,56", "eur", 123_456],
  ["\uff14\uff15\uff10\uff10\uff10", "krw", 45_000],
  ["₩45,000", "krw", 45_000],
  ["", "krw", null],
  ["  ", "usd", null],
] as const)("reads %j %s as a price", (price, currency, amount) => {
  const read = watchPriceFromDraft({ ...emptyWatchDraft(), price, priceCurrency: currency });
  expect(read).toEqual({ maxPrice: amount && { amount, currency } });
});

it.each([
  ["45000.5", "krw", "₩1–₩100,000,000"],
  ["5만", "krw", "₩1–₩100,000,000"],
  ["$45", "krw", "₩1–₩100,000,000"],
  ["99999999999999999999", "krw", "₩1–₩100,000,000"],
  ["-5", "usd", "$0.01–$1,000,000.00"],
  ["0", "usd", "$0.01–$1,000,000.00"],
] as const)("refuses %j %s and says what a price takes", (price, priceCurrency, range) => {
  const url = "https://shop.example.test/cup";
  const draft = { ...emptyWatchDraft(), kind: "restock" as const, url, price, priceCurrency };
  expect(watchFromDraft(draft)).toEqual({ error: `Enter an amount (${range})` });
  // Another kind of watch has no price field to correct it in.
  expect(watchFromDraft({ ...draft, kind: "http" })).toHaveProperty("watch.url", url);
});

it("keeps a price from chat that is over what the field takes, until it is edited", () => {
  const maxPrice = { amount: 150_000_000, currency: "krw" };
  const watch = { kind: "restock", url: "https://shop.example.test/home", maxPrice };
  const draft = draftStateFromRoutine({ crons: [], watch } as never).watch!;
  expect(watchFromDraft(draft)).toHaveProperty("watch.maxPrice", maxPrice);
  for (const edit of [{ price: "150000001" }, { priceCurrency: "usd" as const }])
    expect(watchFromDraft({ ...draft, ...edit })).toHaveProperty("error");
});

it("offers a first price in the currency the page was seen to sell in", () => {
  const watch = { kind: "restock", url: "https://shop.example.test/cup" };
  const seen = (price?: string) => ({ crons: [], watch, watchState: { restock: { price } } });
  const opened = (price?: string) => draftStateFromRoutine(seen(price) as never).watch;
  expect(opened("KRW 48000")).toHaveProperty("priceCurrency", "krw");
  expect(opened("€35")).toHaveProperty("priceCurrency", "eur");
  expect(opened("call us")).toHaveProperty("priceCurrency", "usd");
  expect(opened()).toHaveProperty("priceCurrency", "usd");
});

it("saves a restock watch with its page and its variant when given", () => {
  const draft = {
    ...emptyWatchDraft(),
    kind: "restock" as const,
    url: " https://shop.example.com/item ",
    variant: " Blue / M ",
    track: "id",
  };
  const saved = watchFromDraft(draft);
  expect(saved).toEqual({
    watch: {
      kind: "restock",
      url: "https://shop.example.com/item",
      variant: "Blue / M",
      maxPrice: null,
      everyMinutes: 15,
      loud: false,
    },
  });
  expect(watchFromDraft({ ...draft, variant: " " })).toEqual({
    watch: {
      kind: "restock",
      url: "https://shop.example.com/item",
      maxPrice: null,
      everyMinutes: 15,
      loud: false,
    },
  });
  expect(watchFromDraft({ ...draft, url: "http://shop.example.com/item" })).toHaveProperty("error");
  expect(watchFromDraft({ ...draft, variant: "x".repeat(201) })).toEqual({
    error: "Variant must be at most 200 characters",
  });
});

it("leaves non-URL watch validation to the server, as other watch kinds do", () => {
  for (const invalid of [{ everyMinutes: 1 }, { track: "a,b,c,d,e,f" }]) {
    expect(
      watchFromDraft({
        ...emptyWatchDraft(),
        kind: "http",
        url: "https://example.com/status",
        ...invalid,
      }),
    ).toHaveProperty("watch");
  }
});

it("reads whether a routine runs in the chat", () => {
  const routine: Routine = {
    id: "routine-1",
    botId: "bot-1",
    name: "Digest",
    prompt: "Summarize the day.",
    crons: ["0 9 * * *"],
    timezone: "UTC",
    active: true,
    notify: true,
    inChat: true,
    webhookEnabled: false,
    githubEnabled: false,
    messageProvider: null,
    emailSenders: null,
    eventFilters: {},
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    watch: null,
    watchState: null,
    lastRunAt: null,
    nextRunAt: null,
    endsAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  expect(emptyRoutineDraftState().inChat).toBe(false);
  expect(draftStateFromRoutine(routine).inChat).toBe(true);
  expect(draftStateFromRoutine({ ...routine, inChat: false }).inChat).toBe(false);
});

it("gives a blank routine core's name and instruction, which native clients save", () => {
  expect(routineDefaults()).toEqual({ name: ROUTINE_DEFAULT_NAME, prompt: ROUTINE_DEFAULT_PROMPT });
});

it("reads each trigger's words as a comma list, keeping only the triggers it still has", () => {
  const read = (webhook: string) =>
    eventFiltersFromDraft({
      eventContains: { webhook, chat: "invoice" },
      savedEventFilters: {},
      eventWhere: {},
      webhookEnabled: true,
      githubEnabled: false,
      messageProvider: null,
      emailSenders: null,
      watch: null,
    });
  expect(read(" invoice, past due ,, invoice")).toEqual({
    filters: { webhook: { contains: ["invoice", "past due"] } },
    edited: true,
  });
  expect(read("")).toEqual({ filters: {}, edited: false });
  expect(read("x".repeat(201))).toHaveProperty("error");
  expect(read(Array.from({ length: 11 }, (_, index) => `word ${index}`).join(","))).toHaveProperty(
    "error",
  );
});

it("drops the chat condition with its trigger, so another chat app added after starts without it", () => {
  const draft = {
    ...emptyRoutineDraftState(),
    messageProvider: "slack",
    savedEventFilters: { chat: { contains: ["deploy"], where: { from: ["U123"] } } },
  };
  const swapped = { ...withoutMessageTrigger(draft), messageProvider: "teams" };
  expect(eventFiltersFromDraft(swapped)).toEqual({ filters: {}, edited: true });
});

it("keeps a trigger's field conditions with its words, and sends the change when one is removed", () => {
  const savedEventFilters = {
    webhook: { contains: ["invoice"], where: { status: ["open"], "headers.x-kind": ["a"] } },
  };
  const read = (eventWhere: { webhook?: Record<string, string[]> }) =>
    eventFiltersFromDraft({
      eventContains: {},
      savedEventFilters,
      eventWhere,
      webhookEnabled: true,
      githubEnabled: false,
      messageProvider: null,
      emailSenders: null,
      watch: null,
    });
  expect(read({})).toEqual({ filters: savedEventFilters, edited: false });
  expect(read({ webhook: { status: ["open"] } })).toEqual({
    filters: { webhook: { contains: ["invoice"], where: { status: ["open"] } } },
    edited: true,
  });
});
