// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Routine } from "@rakazo/contracts";
import { ONCE_ROUTINE_CRON } from "@rakazo/core";
import { QueryClient } from "@tanstack/react-query";
import { act, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spaceQueries } from "../../lib/query/query";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";
import type { RoutineDraftState } from "../../lib/routines/routine-draft";
import {
  draftStateFromRoutine,
  emptyRoutineDraftState,
  watchFromDraft,
} from "../../lib/routines/routine-draft";
import { RoutineEditor } from "./RoutineEditor";

// The test alias for the macro package has no Trans, so it renders its children as the web build does.
vi.mock("./routine-editor/model-settings", () => ({ RoutineModelSettings: () => null }));
vi.mock("./RoutineRunHistory", () => ({ RoutineRunHistory: () => null }));
vi.mock("../../lib/query/rpc", () => {
  const rpc = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn(async () => null) }) });
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});

const routine = {
  id: "routine-1",
  botId: "bot-1",
  name: "Daily",
  prompt: "Summarize",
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
  createdAt: "2026-10-01T00:00:00.000Z",
  editable: true,
} as unknown as Routine;

const onBack = vi.fn();
const onClose = vi.fn();
const onSave = vi.fn();
const onClearError = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let latestDraft: RoutineDraftState;

function Harness({ editing }: { editing: Routine | null }) {
  const [draft, setDraft] = useState(
    editing ? draftStateFromRoutine(editing) : emptyRoutineDraftState(),
  );
  latestDraft = draft;
  const noop = vi.fn();
  return (
    <RoutineEditor
      bot={{ id: "bot-1", name: "Bot" }}
      draft={draft}
      onChange={setDraft}
      editing={editing}
      timezone="UTC"
      webhook={{ path: "/hook", secret: null, configured: false }}
      githubPath="/github"
      messageProviders={[]}
      saving={false}
      running={false}
      error={null}
      onBack={onBack}
      onClose={onClose}
      onSave={onSave}
      onClearError={onClearError}
      onSetActive={noop}
      onCopy={noop}
      onTestRun={noop}
      onDelete={noop}
      onEnsureWebhook={async () => {}}
      onRotateWebhook={async () => {}}
      onRevealWebhook={async () => {}}
      onHideWebhook={noop}
    />
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function render(editing: Routine | null) {
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <Harness editing={editing} />
      </I18nProvider>,
    ),
  );
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent === label,
  ) as HTMLButtonElement;

async function typeName(value: string) {
  await typeInto(host.querySelector("input[type=text], input:not([type])")!, value);
}

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("asks before closing a draft with typed work and keeps it on Cancel", async () => {
  await render(null);
  await typeName("Morning digest");
  await act(async () => button("Close").click());
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Discard unsaved changes?");

  await act(async () => button("Cancel").click());
  expect(onClose).not.toHaveBeenCalled();
  expect(latestDraft.name).toBe("Morning digest");
});

it("goes back after Discard is confirmed", async () => {
  await render(null);
  await typeName("Morning digest");
  await act(async () => button("Back").click());
  expect(onBack).not.toHaveBeenCalled();
  await act(async () => button("Discard").click());
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

it("closes at once when nothing was changed", async () => {
  await render(null);
  await act(async () => button("Close").click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain("Discard unsaved changes?");
});

it("treats edits to a saved routine as unsaved until they match it again", async () => {
  await render(routine);
  await act(async () => button("Back").click());
  expect(onBack).toHaveBeenCalledTimes(1);

  await typeName("Weekly");
  await act(async () => button("Close").click());
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => button("Cancel").click());

  await typeName("Daily");
  await act(async () => button("Close").click());
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("counts an edited run time of a one-time routine as unsaved", async () => {
  const oneShot = {
    ...routine,
    crons: [ONCE_ROUTINE_CRON],
    nextRunAt: null,
    lastRunAt: null,
  } as Routine;
  await render(oneShot);
  expect(latestDraft.runAtLocal).not.toBe("");
  await act(async () => button("Back").click());
  expect(onBack).toHaveBeenCalledTimes(1);

  const input = host.querySelector("input[type=datetime-local]") as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "2031-05-06T07:08");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Close").click());
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Discard unsaved changes?");
});

it("keeps a run time edited while saving a one-time routine as unsaved", async () => {
  const oneShot = { ...routine, crons: [ONCE_ROUTINE_CRON] } as Routine;
  await render(oneShot);
  const input = host.querySelector("input[type=datetime-local]") as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "2031-05-06T07:08");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // The save finishes and arms the routine, keeping the edit made while it was in flight.
  await render({ ...oneShot, nextRunAt: "2031-01-01T00:00:00.000Z" } as Routine);
  await act(async () => button("Close").click());
  expect(onClose).not.toHaveBeenCalled();
});

it.each([
  ["a new routine", null, true],
  ["the person's own", { ...routine, runsAs: { name: "Riley", isViewer: true } }, true],
  ["another member's", { ...routine, runsAs: { name: "Dana", isViewer: false } }, false],
])("says that the person's routines are paused on their own only: %s", async (_, editing, says) => {
  root.queryClient.setDefaultOptions({ queries: { staleTime: Infinity, retry: false } });
  root.queryClient.setQueryData(spaceQueries(null, null).routines.getPause.queryKey(), {
    paused: true,
    until: null,
  });
  await render(editing);
  expect(host.textContent!.includes("All your routines are paused")).toBe(says);
  expect(Boolean(button("Resume"))).toBe(says);
});

it("offers an end date only on a repeating routine and removes it with its button", async () => {
  await render({ ...routine, endsAt: "2031-11-30T23:59:59.999Z" } as Routine);
  const input = host.querySelector("input[type=date]") as HTMLInputElement;
  expect(input.value).toBe("2031-11-30");
  await act(async () => button("Remove end date").click());
  expect(latestDraft.endsOn).toBe("");

  await act(async () => root.unmount());
  root = createRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  await render({ ...routine, crons: [ONCE_ROUTINE_CRON] } as Routine);
  expect(host.querySelector("input[type=date]")).toBeNull();
});

it("offers no end date on a routine a webhook starts", async () => {
  await render({ ...routine, webhookEnabled: true } as Routine);
  expect(host.querySelector("input[type=date]")).toBeNull();
});

it("lets the owner clear arguments saved for an MCP event that stopped accepting them", async () => {
  const botId = routine.botId;
  const serverId = "server-1";
  const name = "build.completed";
  const queries = spaceQueries(null, null).routines;
  root.queryClient.setDefaultOptions({ queries: { staleTime: Infinity, retry: false } });
  root.queryClient.setQueryData(queries.mcpEventServers.queryKey({ input: { botId } }), [
    { id: serverId, name: "Build events" },
  ]);
  root.queryClient.setQueryData(queries.mcpEventTypes.queryKey({ input: { botId, serverId } }), [
    { name, acceptsArguments: false, argumentNames: [], requiredArguments: [] },
  ]);
  await render({
    ...routine,
    watch: {
      kind: "mcp",
      everyMinutes: 5,
      loud: false,
      mcpEvent: { serverId, name, arguments: { project: "example" } },
    },
  });
  await act(async () => button("Edit").click());
  await act(async () => button("Advanced").click());
  const args = host.querySelector<HTMLTextAreaElement>('textarea[id$="-args"]');
  expect(args?.value).toBe('{"project":"example"}');
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setValue?.call(args, "");
    args?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(watchFromDraft(latestDraft.watch!)).toHaveProperty("watch.mcpEvent", {
    serverId,
    name,
    arguments: {},
  });
});

it("shows each trigger's words in its own card", async () => {
  await render({
    ...routine,
    messageProvider: "slack",
    webhookEnabled: true,
    eventFilters: { chat: { contains: ["invoice"] } },
  } as Routine);
  const fields = [...document.querySelectorAll<HTMLInputElement>("input[placeholder]")].filter(
    (input) => input.id.endsWith("-contains"),
  );
  expect(fields.map((input) => [input.id.split("-").at(-2), input.value])).toEqual([
    ["webhook", ""],
    ["chat", "invoice"],
  ]);
});

it("lists a trigger's field conditions in its card and removes one", async () => {
  await render({
    ...routine,
    webhookEnabled: true,
    eventFilters: { webhook: { where: { "data.status": ["past_due"] } } },
  } as Routine);
  expect(document.body.textContent).toContain('data.status has "past_due"');
  await act(async () => button(`Remove the condition data.status has "past_due"`).click());
  expect(latestDraft.eventWhere).toEqual({ webhook: {} });
});

it("edits a restock watch's page and variant and shows what its last check saw", async () => {
  await render({
    ...routine,
    watch: {
      kind: "restock",
      url: "https://shop.example.com/item",
      variant: "Blue / M",
      everyMinutes: 15,
      loud: false,
    },
    watchState: {
      checkedAt: "2026-03-01T12:00:00.000Z",
      outcome: "unchanged",
      fingerprint: "f",
      detail: null,
      restock: { availability: "unavailable", lastKnownAvailability: "unavailable", price: "$199" },
    },
  });
  const status = host.querySelector('[data-testid="routine-watch-status"]')?.textContent;
  expect(status).toMatch(/^Last check .+: Out of stock, \$199$/);
  expect(host.textContent).toContain("Variant (optional)");
  expect(host.textContent).not.toContain("Fields to compare");
  expect(watchFromDraft(latestDraft.watch!)).toHaveProperty("watch.variant", "Blue / M");
});

const krw = (amount: number) => ({ amount, currency: "krw" as const });
const cup = { kind: "restock" as const, url: "https://shop.example.test/cup" };
const priceWatch = { ...cup, maxPrice: krw(50_000), everyMinutes: 15, loud: false };
const seen = (amount: number, more: object = {}) => ({
  checkedAt: new Date(2026, 11, 23, 7, 0).toISOString(),
  outcome: "unchanged" as const,
  fingerprint: null,
  detail: null,
  restock: { availability: "available" as const, price: "Sale!", amount: krw(amount) },
  ...more,
});
const failed = seen(9, { outcome: "failed", detail: "Could not check the product page." });
const large = { watch: { ...priceWatch, maxPrice: krw(150_000_000) } };
const watched = (amount = 48_000, more: object = {}) =>
  ({ ...routine, crons: [], watch: priceWatch, watchState: seen(amount), ...more }) as Routine;
const priceField = () =>
  [...host.querySelectorAll("label")].find(
    (label) => label.textContent === "Target price (optional)",
  )?.control as HTMLInputElement | undefined;
const card = () => host.querySelector('[data-testid="routine-watch-card"]')!.textContent;
const status = () => host.querySelector('[data-testid="routine-watch-status"]')?.textContent;
function answerMe(me: object) {
  root.queryClient.setDefaultOptions({ queries: { staleTime: Infinity, retry: false } });
  root.queryClient.setQueryData(spaceQueries(null, null).me.queryKey(), me as never);
}

it.each([
  ["at the price", watched(50_000), "₩50,000, at or below the target price"],
  ["above it", watched(50_001), "₩50,001, above the target price"],
  ["over the field's most", watched(150_000_001, large), "₩150,000,001, above the target price"],
  ["not seen again", watched(48_000, { watchState: null }), undefined],
  ["a failed check", watched(0, { watchState: failed }), "Could not open the product page"],
])("says a watch's price and last check, and saves beside it: %s", async (_, editing, text) => {
  answerMe({ priceWatchEnabled: true });
  await render(editing);
  const { amount } = editing.watch!.maxPrice!;
  expect(card()).toContain(`When the price is ₩${amount.toLocaleString("en")} or less`);
  expect(priceField()?.value).toBe(String(amount));
  expect(status()).toBe(text && `Last check Dec 23, 7:00 AM: ${text}`);
  await act(async () => button("Save").click());
  expect(onSave).toHaveBeenCalledOnce();
});

it("compares what was seen with the saved price only while that one is shown", async () => {
  answerMe({ priceWatchEnabled: true });
  await render(watched());
  await typeInto(priceField()!, "40,000");
  expect(card()).toContain("When the price is ₩40,000 or less");
  expect(status()).toBe("Last check Dec 23, 7:00 AM: ₩48,000");
  await typeInto(priceField()!, "");
  expect(card()).toContain("When something changes");
  expect(watchFromDraft(latestDraft.watch!)).toHaveProperty("watch.maxPrice", null);
  await act(async () => button("Close").click());
  expect(document.body.textContent).toContain("Discard unsaved changes?");
});

it("says beside the price why it is not saved, once Save is pressed", async () => {
  answerMe({ priceWatchEnabled: true });
  await render(watched());
  await typeInto(priceField()!, "5만");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => button("Save").click());
  expect(onSave).not.toHaveBeenCalled();
  expect(onClearError).toHaveBeenCalledOnce();
  const field = priceField()!;
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const reason = document.getElementById(field.getAttribute("aria-describedby")!);
  expect(reason?.getAttribute("role")).toBe("alert");
  expect(reason?.textContent).toBe("Enter an amount (₩1–₩100,000,000)");

  await typeInto(field, "45000");
  expect(field.getAttribute("aria-invalid")).toBeNull();
  await act(async () => button("Save").click());
  expect(onSave).toHaveBeenCalledOnce();
  await typeInto(field, "0");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("offers a price only on a server that can watch one", async () => {
  answerMe({});
  await render({ ...watched(), watch: { ...priceWatch, maxPrice: undefined } });
  expect(priceField()).toBeUndefined();
  answerMe({ priceWatchEnabled: true });
  await act(() => vi.waitFor(() => expect(priceField()?.value).toBe("")));
});
