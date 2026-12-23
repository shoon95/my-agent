import type { Routine } from "@rakazo/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "../api/api";
import type { SaveSend } from "../query/query";
import { queryClient, rpcQuery } from "../query/query";
import { saveWatchPrice } from "./watch-price";

const at = vi.hoisted(() => ({ server: "", account: 0, space: "" }));
vi.mock("../api/api", () => ({
  rpc: vi.fn(),
  currentApiBase: () => at.server,
  selectedSpaceId: () => at.space,
  captureApiRequestContext: async () => ({}),
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => at.account }));
vi.mock("../api/roster-signals", () => ({ useSpaceChanges: () => {} }));

const CHANGED = "This routine changed. Close this and check it.";
const krw = (amount: number) => ({ amount, currency: "krw" as const });
const url = "https://shop.example/mug";
const shown = {
  id: "routine-1",
  createdAt: "2026-12-01T00:00:00Z",
  watch: { kind: "restock", url, maxPrice: krw(50_000), everyMinutes: 15, loud: false },
  watchState: { outcome: "unchanged", restock: { amount: krw(52_300) } },
} as Routine;
const listed = () => rpcQuery("routines/list", { botId: "bot-1" }).queryKey;
const send: SaveSend = (proc, input) => rpc(proc, input as never);
const save = (text = "45000", from = shown) => saveWatchPrice("bot-1", { shown: from, text }, send);

/** What the server holds; the tests change it as another device or a chat would. */
let rows: Routine[];
let onList: () => unknown;
let onUpdate: () => void;
const calls = () => vi.mocked(rpc).mock.calls.map(([proc]) => proc);

beforeEach(() => {
  Object.assign(at, { server: "https://api.example", account: 1, space: "space-a" });
  rows = [shown];
  onList = onUpdate = () => {};
  queryClient.setQueryData(listed(), [shown]);
  vi.mocked(rpc).mockImplementation((async (proc: string, input: Partial<Routine>) => {
    if (proc === "routines/list") onList();
    if (proc === "routines/list") return rows;
    onUpdate();
    rows = rows.map((row) => ({ ...row, watch: input.watch ?? row.watch, watchState: null }));
    return rows[0];
  }) as never);
});
afterEach(() => queryClient.clear());

const change = (watch: Partial<Routine["watch"]>) => {
  rows = [{ ...shown, watch: { ...shown.watch!, ...watch } }];
};

it("changes only the price of the watch as it is now, and drops what was seen before", async () => {
  change({ everyMinutes: 60 });
  await save("45,000");
  const watch = { ...shown.watch, everyMinutes: 60, maxPrice: krw(45_000) };
  expect(rpc).toHaveBeenLastCalledWith(
    "routines/update",
    { routineId: "routine-1", watch },
    expect.anything(),
  );
  expect(queryClient.getQueryData(listed())).toMatchObject([{ watch, watchState: null }]);
});

it.each([
  ["", "krw", "₩1–₩100,000,000"],
  ["5만", "krw", "₩1–₩100,000,000"],
  ["45000.5", "krw", "₩1–₩100,000,000"],
  ["100000001", "krw", "₩1–₩100,000,000"],
  ["0.00", "usd", "$0.01–$1,000,000.00"],
] as const)("sends nothing for %j and says what it takes", async (text, currency, range) => {
  const watch = { ...shown.watch!, maxPrice: { amount: 5_000, currency } };
  const saving = save(text, { ...shown, watch });
  await expect(saving).rejects.toThrow(`Enter an amount (${range})`);
  expect(rpc).not.toHaveBeenCalled();
});

it.each([
  ["the page was changed", () => change({ url: "https://shop.example/cup" })],
  ["the variant was changed", () => change({ variant: "Blue" })],
  ["the price was changed", () => change({ maxPrice: krw(40_000) })],
  ["the server does not know prices", () => change({ maxPrice: undefined })],
  ["the routine was deleted", () => rows.pop()],
])("sends nothing and shows the routine as it is when %s", async (_, elsewhere) => {
  elsewhere();
  await expect(save()).rejects.toThrow(CHANGED);
  expect(calls()).not.toContain("routines/update");
  await vi.waitFor(() => expect(queryClient.getQueryData(listed())).toEqual(rows));
});

const conflict = () => {
  change({ url: "https://shop.example/cup" });
  throw Object.assign(new Error("Routine changed; retry."), { code: "CONFLICT" });
};

it("says so when the routine changes while the price is on its way", async () => {
  onUpdate = conflict;
  await expect(save()).rejects.toThrow(CHANGED);
  await vi.waitFor(() => expect(queryClient.getQueryData(listed())).toEqual(rows));
});

it.each([
  ["server", { server: "https://other.example" }],
  ["account", { account: 2 }],
  ["Space", { space: "space-b" }],
])("sends and reads nothing more once the %s is another one", async (_, other) => {
  const home = { ...at };
  onList = () => Object.assign(at, other);
  await expect(save()).rejects.toThrow("Something went wrong");
  Object.assign(at, home);
  change({ maxPrice: krw(45_000) });
  await expect(save()).rejects.toThrow("Something went wrong");
  expect(calls()).toEqual(["routines/list", "routines/list"]);

  Object.assign(at, home);
  rows = [shown];
  onList = () => {};
  onUpdate = () => {
    Object.assign(at, other);
    conflict();
  };
  await expect(save()).rejects.toThrow("Something went wrong");
  expect(calls().slice(2)).toEqual(["routines/list", "routines/update"]);
});

it("keeps the saved price on screen when a save fails, and takes a retry that had got through", async () => {
  onUpdate = () => {
    change({ maxPrice: krw(45_000) });
    throw new Error("Network request failed");
  };
  await expect(save()).rejects.toThrow("Network request failed");
  expect(queryClient.getQueryData(listed())).toEqual([shown]);
  await save();
  expect(calls().filter((proc) => proc === "routines/update")).toHaveLength(1);
  await vi.waitFor(() => expect(queryClient.getQueryData(listed())).toEqual(rows));
});
