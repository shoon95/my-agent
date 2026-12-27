// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { CalendarEntry, CreateCalendarEntryInput } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  notifications: { subscribe: vi.fn() },
  bots: { list: vi.fn() },
  calendar: { range: vi.fn(), createEntry: vi.fn(), updateEntry: vi.fn() },
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => null,
}));
vi.mock("../../lib/use-lab", () => ({ useWorkspaceApps: () => [] }));
vi.mock("../../components/WindowChrome", () => ({ WindowChrome: () => null }));

import { CalendarPage } from "./Calendar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
i18n.loadAndActivate({ locale: "en", messages: {} });

afterEach(() => vi.useRealTimers());

const buttons = (text: string) =>
  [...document.querySelectorAll("button")].filter((button) => button.textContent?.trim() === text);

async function click(text: string) {
  await vi.waitFor(() => expect(buttons(text)).not.toHaveLength(0));
  await act(async () => buttons(text)[0]!.click());
}

const input = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;

async function fill(id: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input(id),
      value,
    );
    input(id).dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function mount() {
  api.notifications.subscribe.mockReturnValue(
    (async function* () {
      await new Promise(() => {});
    })(),
  );
  api.bots.list.mockResolvedValue([]);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <CalendarPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  return () => {
    act(() => root.unmount());
    container.remove();
  };
}

it("keeps the last day of an all-day entry, on the calendar and when editing it", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 1, 12) });
  const entries: CalendarEntry[] = [];
  api.calendar.range.mockImplementation(async () => [...entries]);
  api.calendar.createEntry.mockImplementation(async (created: CreateCalendarEntryInput) => {
    entries.push({
      id: "rec:1",
      source: "collection",
      title: created.title,
      startsAt: created.startsAt,
      endsAt: created.endsAt ?? null,
      allDay: created.allDay,
      status: "planned",
      notes: null,
      location: null,
      editable: true,
      collectionId: null,
      recordId: "1",
      routineId: null,
      botId: null,
      meetingSessionId: null,
    });
  });
  const unmount = await mount();
  try {
    await click("New");
    await fill("cal-new-title", "Offsite");
    await act(async () => input("cal-new-allday").click());
    await fill("cal-new-start", "2026-06-01");
    await fill("cal-new-end", "2026-06-03");
    await act(async () => input("cal-new-title").form!.requestSubmit());

    await vi.waitFor(() => expect(buttons("Offsite")).toHaveLength(3));
    await click("Offsite");
    await click("Edit");
    expect(input("cal-edit-end").value).toBe("2026-06-03");
    const update = deferred<void>();
    api.calendar.updateEntry.mockReturnValue(update.promise);
    await act(async () => input("cal-edit-title").form!.requestSubmit());
    await act(flush);
    expect(input("cal-edit-title").matches(":disabled")).toBe(true);
    await act(async () => update.resolve());
  } finally {
    unmount();
  }
});

it("starts each new event without the times of the one before", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 10, 9) });
  api.calendar.range.mockResolvedValue([]);
  const create = deferred<void>();
  api.calendar.createEntry.mockReset().mockResolvedValue({}).mockReturnValueOnce(create.promise);
  const unmount = await mount();
  try {
    await click("New");
    await fill("cal-new-title", "Offsite");
    await fill("cal-new-end", "2026-06-12T17:00");
    await act(async () => input("cal-new-title").form!.requestSubmit());
    await act(flush);
    expect(input("cal-new-title").matches(":disabled")).toBe(true);
    await act(async () => create.resolve());
    await vi.waitFor(() => expect(input("cal-new-title")).toBeNull());

    vi.setSystemTime(new Date(2026, 5, 10, 14));
    await click("New");
    await fill("cal-new-title", "Lunch");
    await act(async () => input("cal-new-title").form!.requestSubmit());
    expect(api.calendar.createEntry).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "Lunch",
        startsAt: new Date(2026, 5, 10, 14).toISOString(),
        endsAt: null,
      }),
    );
  } finally {
    unmount();
  }
});

it("names weekdays in the app's language and statuses by their label", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 10, 9) });
  i18n.loadAndActivate({ locale: "es", messages: {} });
  api.calendar.range.mockResolvedValue([
    {
      id: "rec:1",
      source: "collection",
      title: "Offsite",
      startsAt: new Date(2026, 5, 10).toISOString(),
      endsAt: null,
      allDay: true,
      status: "planned",
      notes: null,
      location: null,
      editable: false,
      collectionId: null,
      recordId: "1",
      routineId: null,
      botId: null,
      meetingSessionId: null,
    },
  ]);
  const unmount = await mount();
  try {
    await click("Offsite");
    const text = document.body.textContent ?? "";
    expect(text).toContain(["dom", "lun", "mar", "mié", "jue", "vie", "sáb"].join(""));
    // Tests render English copy, so this checks the status label instead of the raw value.
    expect(text).toContain("Planned");
    expect(text).not.toMatch(/\bplanned\b/);
  } finally {
    unmount();
    i18n.loadAndActivate({ locale: "en", messages: {} });
  }
});

it("saves an event's place, links it to a map, and asks before opening a meeting link", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 10, 9) });
  const unreadable = "https://meet.example.test:abc (passcode 1)";
  const meeting = "https://meet.example.test/a (passcode 1)";
  const entries = ["Pier 39 & Embarcadero", meeting, null, unreadable].map(
    (location, index): CalendarEntry => ({
      id: `rec:${index}`,
      source: "collection",
      title: `Event ${index}`,
      startsAt: new Date(2026, 5, 10, 9 + index).toISOString(),
      endsAt: null,
      allDay: false,
      status: "planned",
      notes: null,
      location,
      editable: true,
      collectionId: null,
      recordId: `${index}`,
      routineId: null,
      botId: null,
      meetingSessionId: null,
    }),
  );
  // A server from before places sends none.
  delete (entries[2] as Partial<CalendarEntry>).location;
  api.calendar.range.mockResolvedValue(entries);
  api.calendar.createEntry.mockReset().mockResolvedValue({});
  api.calendar.updateEntry.mockReset().mockResolvedValue({});
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const links = () => [...document.querySelectorAll<HTMLAnchorElement>('[role="dialog"] a')];
  const press = async (link: HTMLAnchorElement) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => link.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const save = async (id: string) => {
    await act(async () => input(id).form!.requestSubmit());
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  };
  const unmount = await mount();
  try {
    await click("New");
    await fill("cal-new-title", "Dentist");
    await fill("cal-new-location", " Pier 39 ");
    await save("cal-new-title");
    expect(api.calendar.createEntry.mock.lastCall![0]).toMatchObject({ location: "Pier 39" });

    await click("Event 0");
    expect(links().map((link) => [link.textContent, link.href])).toEqual([
      [
        "Pier 39 & Embarcadero",
        "https://www.google.com/maps/search/?api=1&query=Pier%2039%20%26%20Embarcadero",
      ],
    ]);
    expect(await press(links()[0]!)).toBe(false);
    await click("Edit");
    await fill("cal-edit-title", "Walk");
    await save("cal-edit-title");
    expect(api.calendar.updateEntry.mock.lastCall![0]).not.toHaveProperty("location");
    await click("Event 0");
    await click("Edit");
    expect(input("cal-edit-location").value).toBe("Pier 39 & Embarcadero");
    await fill("cal-edit-location", " ");
    await save("cal-edit-title");
    expect(api.calendar.updateEntry.mock.lastCall![0]).toMatchObject({ location: null });

    await click("Event 2");
    expect(links()).toEqual([]);
    await click("Edit");
    await fill("cal-edit-location", "Coit Tower");
    await save("cal-edit-title");
    expect(api.calendar.updateEntry.mock.lastCall![0]).toMatchObject({ location: "Coit Tower" });

    // Nothing opens for an address that cannot be read: a map would be sent the passcode.
    await click("Event 3");
    expect(links().map((link) => [link.textContent, link.hasAttribute("href")])).toEqual([
      [unreadable, false],
    ]);
    await click("Edit");
    await save("cal-edit-title");

    await click("Event 1");
    expect(links()[0]!.textContent).toBe("https://meet.example.test/a (passcode 1)");
    expect(await press(links()[0]!)).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain(
      "https://meet.example.test/a",
    );
    await click("New");
    expect(input("cal-new-location").value).toBe("");
  } finally {
    unmount();
    open.mockRestore();
  }
});

it("hides repeating routines until asked, so they do not cover the events", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 5, 1, 12) });
  const entry = (id: string, title: string, day: number, routineId: string | null) => ({
    id,
    source: routineId ? "routine" : "collection",
    title,
    startsAt: new Date(2026, 5, day, 9).toISOString(),
    endsAt: null,
    allDay: false,
    status: null,
    notes: null,
    location: null,
    editable: false,
    collectionId: null,
    recordId: null,
    routineId,
    repeats: Boolean(routineId),
    botId: null,
    meetingSessionId: null,
  });
  api.calendar.range.mockResolvedValue([
    entry("b1", "Brief", 1, "brief"),
    entry("b2", "Brief", 2, "brief"),
    entry("m", "Rent", 1, "monthly"),
    entry("d", "Dentist", 2, null),
  ]);
  const shown = (title: string) =>
    [...document.querySelectorAll("button")].filter((button) =>
      button.textContent?.includes(title),
    );
  const unmount = await mount();
  try {
    await vi.waitFor(() => expect(shown("Dentist")).toHaveLength(1));
    expect(shown("Brief")).toHaveLength(0);
    expect(shown("Rent")).toHaveLength(0);
    await click("Routines");
    expect(shown("Brief")).toHaveLength(2);
    expect(shown("Rent")).toHaveLength(1);
    expect(shown("Dentist")).toHaveLength(1);
  } finally {
    unmount();
  }
});
