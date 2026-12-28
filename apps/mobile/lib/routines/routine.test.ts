import type { Routine } from "@rakazo/contracts";
import { priceCheckText } from "@rakazo/i18n/watch-price";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routineRowDetail, routineTriggerRows } from "./routine.js";

const state = vi.hoisted(() => ({ personal: false }));
vi.mock("../settings/personal-server", () => ({ personalServer: () => state.personal }));
afterEach(() => {
  state.personal = false;
});

function routine(partial: Partial<Routine>): Routine {
  return {
    id: "routine-1",
    botId: "bot-1",
    name: "Weekly review",
    prompt: "Review the week.",
    crons: [],
    timezone: "UTC",
    active: true,
    notify: true,
    inChat: false,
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
    ...partial,
  };
}

describe("routineTriggerRows", () => {
  it("shows readable schedules, then the other triggers", () => {
    expect(
      routineTriggerRows(
        routine({
          crons: ["0 6 * * 0", "30 8 * * 1-5"],
          webhookEnabled: true,
          watch: { kind: "files", paths: ["inbox"], everyMinutes: 15, loud: false },
        }),
        "UTC",
      ),
    ).toEqual([
      "Every Sunday at 6:00 AM",
      "Weekdays at 8:30 AM",
      "Webhook",
      "When something changes",
    ]);
  });

  it("개인 앱에서는 말로 옮길 수 없는 반복 규칙을 그대로 보여 주지 않는다", () => {
    const rows = () =>
      routineTriggerRows(routine({ crons: ["*/10 9-18 * * 1-5", "0 9 * * 1,3"] }), "UTC");
    expect(rows()[0]).toBe("Cron */10 9-18 * * 1-5");
    state.personal = true;
    expect(rows()).toEqual(["특별한 규칙으로 반복해요", "Every Monday and Wednesday at 9:00 AM"]);
  });

  it("says what each event trigger waits for", () => {
    expect(
      routineTriggerRows(
        routine({
          webhookEnabled: true,
          githubEnabled: true,
          eventFilters: {
            webhook: { contains: ["invoice", "past due"], where: { "data.status": ["open"] } },
          },
        }),
        "UTC",
      ),
    ).toEqual(['Webhook with "invoice" or "past due"; data.status has "open"', "Git event"]);
  });

  it("names the routine's zone on schedules when it isn't the device's", () => {
    expect(
      routineTriggerRows(routine({ crons: ["0 9 * * 1"], timezone: "Europe/Berlin" }), "UTC"),
    ).toEqual(["Every Monday at 9:00 AM (Europe/Berlin)"]);
  });

  it("uses the server's delay status, without diagnosing worker health", () => {
    expect(routineRowDetail(routine({ scheduleDelayed: true }), "UTC")).toBe("Schedule delayed");
    expect(routineRowDetail(routine({ active: false, scheduleDelayed: true }), "UTC")).toBe(
      "Paused",
    );
  });
});

describe("routineRowDetail", () => {
  it("says until when the routine ends", () => {
    const year = new Date().getUTCFullYear();
    expect(
      routineRowDetail(
        routine({ crons: ["30 8 * * 1-5"], endsAt: `${year}-11-30T23:59:59.999Z` }),
        "UTC",
      ),
    ).toBe("Weekdays at 8:30 AM, until Nov 30");
  });

  it("shows the schedule without Active or the device's own time zone", () => {
    expect(routineRowDetail(routine({ crons: ["30 8 * * 1-5"] }), "UTC")).toBe(
      "Weekdays at 8:30 AM",
    );
  });

  it("joins several triggers and names a time zone other than the device's", () => {
    expect(
      routineRowDetail(
        routine({
          crons: ["0 6 * * *", "0 9 * * 1"],
          timezone: "Europe/Berlin",
          webhookEnabled: true,
        }),
        "America/New_York",
      ),
    ).toBe("Every day at 6:00 AM, Every Monday at 9:00 AM, Webhook (Europe/Berlin)");
  });

  it("ends with Paused only when paused", () => {
    expect(routineRowDetail(routine({ active: false, crons: ["0 * * * *"] }), "UTC")).toBe(
      "Every hour, Paused",
    );
    expect(routineRowDetail(routine({ active: false, timezone: "Asia/Tokyo" }), "UTC")).toBe(
      "Asia/Tokyo, Paused",
    );
  });

  it("keeps the time zone when the device's is unknown", () => {
    expect(routineRowDetail(routine({ crons: ["0 6 * * *"] }), undefined)).toBe(
      "Every day at 6:00 AM (UTC)",
    );
  });

  it("names another member a routine runs as, and stays quiet about the viewer's own", () => {
    const row = (runsAs: Routine["runsAs"]) =>
      routineRowDetail(routine({ crons: ["30 8 * * 1-5"], runsAs }), "UTC");
    expect(row({ name: "Dana", isViewer: false })).toBe("Weekdays at 8:30 AM, Dana");
    expect(row({ name: "Riley", isViewer: true })).toBe("Weekdays at 8:30 AM");
    expect(row(null)).toBe("Weekdays at 8:30 AM");
    expect(row(undefined)).toBe("Weekdays at 8:30 AM");
  });
});

describe("a price watch", () => {
  const krw = (amount: number) => ({ amount, currency: "krw" as const });
  const every = { everyMinutes: 15, loud: false };
  const url = "https://shop.example/mug";
  const watch = { kind: "restock" as const, url, maxPrice: krw(50_000), ...every };
  type State = NonNullable<Routine["watchState"]>;
  const seen = (restock: Partial<State["restock"]>, more: Partial<State> = {}): State => ({
    checkedAt: new Date(2026, 11, 23, 7, 0).toISOString(),
    outcome: "unchanged",
    fingerprint: null,
    detail: null,
    restock: { availability: "available", ...restock },
    ...more,
  });
  const failed = (detail: string) => seen({ amount: krw(48_900) }, { outcome: "failed", detail });
  const compare = "Could not compare the price on this page:";
  const unread = "Could not read a price on the page";
  const inDollars = "The page only shows a price in USD, so it could not be compared";
  const closed = "Could not open the product page";

  it("is named by its price, unlike a restock watch", () => {
    const priced = routine({ watch, active: false });
    expect(routineTriggerRows(priced, "UTC")).toEqual(["When the price is ₩50,000 or less"]);
    expect(routineRowDetail(priced, "UTC")).toBe("When the price is ₩50,000 or less, Paused");
    const restock = routine({ watch: { ...watch, maxPrice: undefined } });
    expect(routineTriggerRows(restock, "UTC")).toEqual(["When something changes"]);
  });

  it.each([
    ["a price", seen({ amount: krw(52_300) }), "₩52,300"],
    ["sold out", seen({ availability: "unavailable", amount: krw(9_000) }), "Out of stock, ₩9,000"],
    ["sold out, no price", seen({ availability: "unavailable" }), "Out of stock"],
    ["another currency", seen({ amount: { amount: 3_500, currency: "usd" } }), inDollars],
    ["no price", seen({ price: "월 4,075원" }), unread],
    ["no price, thrice", failed(`${compare} the page names no selling price.`), unread],
    ["another currency, thrice", failed(`${compare} it is in USD, not KRW.`), inDollars],
    ["a missing page", failed("Product page check returned status 404."), `${closed} (404)`],
    ["no answer", failed("Could not check the product page."), closed],
    ["another failure", failed("The settings are not valid."), "The settings are not valid."],
  ])("says when it last checked and what it saw: %s", (_, watchState, text) => {
    expect(priceCheckText(routine({ watch, watchState }), "en-US")).toBe(
      `Last check Dec 23, 7:00 AM: ${text}`,
    );
  });

  it("shows none of the page's own words", () => {
    const said = "Pay now";
    const words = { productName: said, variant: said, seller: said, price: said };
    for (const restock of [words, { ...words, amount: krw(45_000) }]) {
      const watchState = seen(restock, { outcome: "changed", detail: said });
      expect(priceCheckText(routine({ watch, watchState }), "en-US")).not.toContain(said);
    }
  });

  it("says nothing before a first check, as after its price changed, or for another watch", () => {
    expect(priceCheckText(routine({ watch, watchState: null }), "en-US")).toBeNull();
    const restock = { ...watch, maxPrice: undefined };
    expect(priceCheckText(routine({ watch: restock, watchState: seen({}) }), "en-US")).toBeNull();
  });
});
