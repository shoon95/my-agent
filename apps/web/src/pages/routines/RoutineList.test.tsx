// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { Routine } from "@rakazo/contracts";
import { toast } from "@rakazo/ui-web";
import { QueryClient } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { spaceChanged } from "../../lib/query/space-changes";
import { RoutineList, routineTriggerSummary } from "./RoutineList";

const routines = vi.hoisted(() => ({ getPause: vi.fn(), setPause: vi.fn() }));
vi.mock("../../lib/query/rpc", () => ({
  rpc: { routines },
  rpcForSpace: () => ({ routines }),
  createSpaceRpc: () => ({ routines }),
  selectedSpaceId: () => null,
}));

function routine(index: number): Routine {
  return {
    id: `routine-${index}`,
    botId: "bot-1",
    name: `Routine ${index}`,
    prompt: "",
    crons: ["0 9 * * *"],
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
    createdAt: "2026-10-01T00:00:00.000Z",
  };
}

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  routines.getPause.mockReset().mockResolvedValue({ paused: false, until: null });
  routines.setPause.mockReset().mockResolvedValue({ paused: false, until: null });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createQueryRoot(container, client);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(props: Partial<ComponentProps<typeof RoutineList>>) {
  const handlers = {
    onCreate: vi.fn(),
    onEdit: vi.fn(),
    onRun: vi.fn(),
    onStop: vi.fn(),
    onToggle: vi.fn(),
  };
  await act(async () => {
    root.render(<RoutineList routines={[]} loaded {...handlers} {...props} />);
  });
  return handlers;
}

it.each([false, true])(
  "runs the chosen routine without opening or toggling it (preview: %s)",
  async (preview) => {
    const paused = { ...routine(2), active: false };
    const { onRun, onEdit, onToggle, onStop } = await render({
      routines: [routine(1), paused],
      runningRoutineId: "routine-1",
      preview,
    });
    const actions = container.querySelectorAll<HTMLButtonElement>('[aria-label="Run now"]');
    expect(actions).toHaveLength(1);
    await act(async () => actions[0]?.click());
    expect(onRun).toHaveBeenCalledExactlyOnceWith(paused);
    expect(onEdit).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
  },
);

it("turns a routine off from its row's switch", async () => {
  const first = routine(1);
  const { onToggle, onEdit } = await render({ routines: [first] });
  const toggle = container.querySelector<HTMLElement>('[aria-label="Turn Routine 1 on or off"]');
  expect(toggle?.getAttribute("role")).toBe("switch");
  await act(async () => toggle?.click());
  expect(onToggle).toHaveBeenCalledExactlyOnceWith(first, false);
  expect(onEdit).not.toHaveBeenCalled();
});

it("previews only the first three routines", async () => {
  await render({ routines: [1, 2, 3, 4].map(routine), preview: true });
  expect([...container.querySelectorAll('[role="switch"]')]).toHaveLength(3);
  expect(container.textContent).not.toContain("Routine 4");
});

it("previews a New routine row once a bot has none", async () => {
  const { onCreate } = await render({ preview: true });
  const create = container.querySelector<HTMLButtonElement>(
    '[data-testid="routine-create-button"]',
  );
  expect(create?.textContent).toBe("New routine");
  await act(async () => create?.click());
  expect(onCreate).toHaveBeenCalledOnce();
});

it("still offers New routine when a bot's routines have not loaded", async () => {
  await render({ preview: true, loaded: false });
  expect(container.querySelector('[data-testid="routine-create-button"]')).not.toBeNull();
});

it("previews the soonest scheduled routines first", async () => {
  const later = { ...routine(1), nextRunAt: "2026-11-20T09:00:00.000Z" };
  const paused = { ...routine(2), active: false };
  const soon = { ...routine(3), nextRunAt: "2026-11-17T09:00:00.000Z" };
  const soonest = { ...routine(4), nextRunAt: "2026-11-16T09:00:00.000Z" };
  await render({ routines: [later, paused, soon, soonest], preview: true });
  expect(
    [...container.querySelectorAll('[role="switch"]')].map((node) =>
      node.getAttribute("aria-label"),
    ),
  ).toEqual(["Turn Routine 4 on or off", "Turn Routine 3 on or off", "Turn Routine 1 on or off"]);
});

it("offers no switch to restart a one-shot that already ran", async () => {
  const done = {
    ...routine(1),
    active: false,
    crons: ["@once"],
    lastRunAt: "2026-11-16T09:00:00.000Z",
  };
  // Set again since it ran, for a time it missed.
  const missed = {
    ...done,
    id: "routine-2",
    name: "Routine 2",
    onceAt: "2026-11-17T09:00:00.000Z",
  };
  const others = { ...missed, id: "routine-3", name: "Routine 3", editable: false };
  await render({ routines: [done, missed, others] });
  const toggle = (name: string) =>
    container.querySelector(`[aria-label="Turn ${name} on or off"]`)?.hasAttribute("data-disabled");
  expect(["Routine 1", "Routine 2", "Routine 3"].map(toggle)).toEqual([true, false, true]);
});

it("names a routine's owner only when it is another member's", async () => {
  await render({
    routines: [
      { ...routine(1), runsAs: { name: "Dana", isViewer: false } },
      { ...routine(2), runsAs: { name: "Riley", isViewer: true } },
      routine(3),
      { ...routine(4), runsAs: null },
    ],
  });
  expect(
    [...container.querySelectorAll('[data-testid="routine-owner"]')].map(
      (node) => node.textContent,
    ),
  ).toEqual(["Dana"]);
});

it("names a price watch by its price", () => {
  const maxPrice = { amount: 50_000, currency: "krw" as const };
  const url = "https://shop.example.test/cup";
  const watch = { kind: "restock" as const, url, maxPrice, everyMinutes: 15, loud: false };
  const summary = routineTriggerSummary({ ...routine(1), crons: [], watch });
  expect(summary).toBe("When the price is ₩50,000 or less");
});

it("says until when a routine ends", () => {
  const year = new Date().getUTCFullYear();
  expect(routineTriggerSummary({ ...routine(1), endsAt: `${year}-11-30T23:59:59.999Z` })).toBe(
    "Every day at 9:00 AM, until Nov 30",
  );
});

it("says what each event trigger waits for", () => {
  expect(
    routineTriggerSummary({
      ...routine(1),
      crons: [],
      webhookEnabled: true,
      githubEnabled: true,
      eventFilters: { git: { contains: ["invoice", "past due"], where: { branch: ["main"] } } },
    }),
  ).toBe('When a webhook fires, Git event with "invoice" or "past due"; branch is "main"');
});

const mine = { ...routine(1), runsAs: { name: "Riley", isViewer: true } };
const theirs = { ...routine(2), runsAs: { name: "Dana", isViewer: false } };
const paused = "All your routines are paused";
const settled = (check: () => void) => act(async () => vi.waitFor(check));
const resume = () =>
  [...container.querySelectorAll("button")].find((button) => button.textContent === "Resume");

it.each([false, true])(
  "says that the person's routines are paused and resumes them (preview: %s)",
  async (preview) => {
    routines.getPause.mockResolvedValueOnce({ paused: true, until: null });
    await render({ routines: [theirs, mine], preview });
    await settled(() => expect(container.textContent).toContain(paused));
    expect(container.textContent).not.toContain("Until");

    await act(async () => resume()?.click());
    expect(routines.setPause.mock.calls[0]?.[0]).toEqual({ paused: false });
    await settled(() => expect(container.textContent).not.toContain(paused));
    expect(resume()).toBeUndefined();
  },
);

it("never says that routines of others or of someone who left are paused", async () => {
  await render({ routines: [theirs, { ...routine(3), runsAs: null }] });
  // Nothing here for it to stop, so it is not even asked for.
  expect(routines.getPause).not.toHaveBeenCalled();
});

it("shows only the list on a server without the pause", async () => {
  routines.getPause.mockRejectedValue(new Error("Not Found"));
  await render({ routines: [mine] });
  await settled(() => expect(root.queryClient.isFetching()).toBe(0));
  expect(container.textContent).toBe("Routine 1Every day at 9:00 AMCreate routine");
});

it("says until when, and no longer once that time has passed", async () => {
  vi.useFakeTimers();
  const until = "2031-01-03T15:00:00.000Z";
  routines.getPause.mockResolvedValueOnce({ paused: true, until });
  await render({ routines: [mine] });
  await act(async () => vi.advanceTimersByTimeAsync(1));
  const time = new Date(until).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
  expect(container.textContent).toContain(`${paused}Until ${time}`);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(container.textContent).not.toContain(paused);
});

it("follows a pause set on another device", async () => {
  await render({ routines: [mine] });
  await settled(() => expect(root.queryClient.isFetching()).toBe(0));
  expect(container.textContent).not.toContain(paused);
  routines.getPause.mockResolvedValue({ paused: true, until: null });
  await act(async () => spaceChanged("routines", root.queryClient));
  await settled(() => expect(container.textContent).toContain(paused));
});

it("takes the notice away once resumed, even when the read after it fails", async () => {
  routines.getPause
    .mockResolvedValueOnce({ paused: true, until: null })
    .mockRejectedValue(new Error("offline"));
  await render({ routines: [mine] });
  await settled(() => expect(resume()).toBeDefined());
  await act(async () => resume()?.click());
  await settled(() => expect(routines.getPause).toHaveBeenCalledTimes(2));
  await settled(() => expect(container.textContent).not.toContain(paused));
});

it("still offers to resume after resuming failed", async () => {
  const failed = vi.spyOn(toast, "error").mockReturnValue("");
  routines.getPause.mockResolvedValue({ paused: true, until: null });
  routines.setPause.mockRejectedValue(new Error("offline"));
  await render({ routines: [mine] });
  await settled(() => expect(resume()).toBeDefined());
  await act(async () => resume()?.click());
  await settled(() => expect(failed).toHaveBeenCalledOnce());
  expect(resume()?.disabled).toBe(false);
});
