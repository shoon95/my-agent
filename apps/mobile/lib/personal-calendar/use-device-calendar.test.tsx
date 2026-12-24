// @vitest-environment jsdom

import type { NativeCalendarRequest, PendingApproval } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ active: true, changed: () => {} }));
const rpc = vi.hoisted(() => vi.fn());
const prepareDeviceRequest = vi.hoisted(() => vi.fn());
vi.mock("../api/api", () => ({
  captureApiRequestContext: vi.fn(async () => ({})),
  currentApiBase: () => "https://api.test",
  selectedSpaceId: () => "space",
  rpc,
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../api/roster-signals", () => ({
  useSpaceChanges: (_kind: string, read: () => void, enabled: boolean) => {
    app.changed = () => enabled && read();
  },
}));
vi.mock("../platform/app-foreground", () => ({
  currentActive: () => app.active,
  useAppActive: () => app.active,
}));
vi.mock("../platform/monitoring", () => ({ reportMobileError: vi.fn() }));
vi.mock("./device-calendar-key", () => ({ nativeCalendarDeviceKey: () => "this-phone" }));
vi.mock("./device-requests", () => ({ prepareDeviceRequest }));

import { noteAllowedRuns } from "./allowed-runs";
import { useAllowedRunRequests, useDeviceCalendar } from "./use-device-calendar";

const card = (run: string, bot: string) =>
  ({ bot: { id: bot }, message: { id: `card-${run}`, runId: run } }) as PendingApproval;
const request = (runId: string, action: string) =>
  ({
    id: `${runId} ${action}`,
    runId,
    threadId: "chat",
    remainingMs: 90_000,
    operation: { action },
  }) as NativeCalendarRequest;

/** What each bot's runs wait for this phone to do. */
let waiting: Record<string, NativeCalendarRequest[]>;
/** What the phone was asked to do, in order. */
let asked: string[];
let root: Root;
const Approvals = ({ focused = true }) => {
  useAllowedRunRequests(focused);
  return null;
};
const Chat = () => {
  useDeviceCalendar("bot-1", true);
  return null;
};
const draw = (screen: React.ReactNode) => act(async () => root.render(screen));
const signal = () => act(async () => app.changed());
const readBots = () =>
  rpc.mock.calls.filter(([path]) => path.endsWith("Pending")).map(([, { botId }]) => botId);

beforeEach(() => {
  vi.clearAllMocks();
  app.active = true;
  asked = [];
  waiting = {
    "bot-1": [
      request("run-other", "create_calendar_event"),
      request("run-a", "create_calendar_event"),
      request("run-a", "set_phone_alarm"),
      request("run-a", "get_current_location"),
      request("run-a", "search_contacts"),
      request("run-a", "list_calendars"),
    ],
    "bot-2": [request("run-b", "create_reminder")],
  };
  rpc.mockImplementation(async (path: string, input: { botId: string; id: string }) => {
    if (path === "threads/nativeCalendarPending") return waiting[input.botId];
    for (const [bot, requests] of Object.entries(waiting)) {
      const claimed = requests.find(({ id }) => id === input.id);
      if (path !== "threads/nativeCalendarClaim" || !claimed) continue;
      waiting[bot] = requests.filter((other) => other !== claimed);
      return claimed;
    }
    return null;
  });
  prepareDeviceRequest.mockImplementation(async ({ action }: { action: string }) => {
    asked.push(action);
    return { perform: async () => ({ status: "ok", data: {} }) };
  });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

it("answers for the runs allowed on the approvals screen, and for no other", async () => {
  await draw(<Approvals />);
  await signal();
  expect(rpc).not.toHaveBeenCalled();
  noteAllowedRuns("allow", [
    card("run-a", "bot-1"),
    card("run-b", "bot-2"),
    card("run-c", "bot-1"),
  ]);
  noteAllowedRuns("deny", [card("run-d", "bot-3")]);
  await signal();
  // What is read may be given without asking, so it waits for the chat itself.
  expect(asked).toEqual(["create_calendar_event", "set_phone_alarm", "create_reminder"]);
  expect(readBots()).toEqual(["bot-1", "bot-2"]);
  expect(waiting["bot-1"]!.map(({ id }) => id)).toEqual([
    "run-other create_calendar_event",
    "run-a get_current_location",
    "run-a search_contacts",
    "run-a list_calendars",
  ]);
});

it("puts up one dialog at a time, and reads again once it is answered", async () => {
  const answer = deferred<{ status: "cancelled" }>();
  prepareDeviceRequest.mockReturnValueOnce(answer.promise);
  await draw(<Approvals />);
  noteAllowedRuns("allow", [card("run-a", "bot-1"), card("run-b", "bot-2")]);
  await signal();
  await signal();
  expect(prepareDeviceRequest).toHaveBeenCalledTimes(1);
  await act(async () => answer.resolve({ status: "cancelled" }));
  expect(asked).toEqual(["set_phone_alarm", "create_reminder"]);
  expect(readBots()).toEqual(["bot-1", "bot-2", "bot-1", "bot-2"]);
});

it("still answers for the others when one bot can't be read", async () => {
  await draw(<Approvals />);
  noteAllowedRuns("allow", [card("run-a", "bot-1"), card("run-b", "bot-2")]);
  rpc.mockRejectedValueOnce(new Error("gone"));
  await signal();
  expect(asked).toEqual(["create_reminder"]);
});

it("leaves the requests alone while the app is left or another screen is in front, and once closed", async () => {
  await draw(<Approvals />);
  noteAllowedRuns("allow", [card("run-a", "bot-1")]);
  app.active = false;
  await signal();
  app.active = true;
  await draw(<Approvals focused={false} />);
  await signal();
  expect(rpc).not.toHaveBeenCalled();
  // Coming back finds what is still waiting without another signal.
  await draw(<Approvals />);
  expect(asked).toEqual(["create_calendar_event", "set_phone_alarm"]);
  await draw(null);
  rpc.mockClear();
  await draw(<Approvals />);
  await signal();
  expect(rpc).not.toHaveBeenCalled();
});

it("answers everything its own bot asks for in an open chat", async () => {
  await draw(<Chat />);
  expect(readBots()).toEqual(["bot-1"]);
  expect(asked).toHaveLength(6);
});
