import { expect, it } from "vitest";
import { McpEventRequestError } from "../mcp/events/event-client.js";
import { checkRoutineMcpWatch, mcpWatchOutcome } from "./routine-mcp-watch.js";
import { routineMcpEventNote } from "./routine-watch.prompt.js";

const now = new Date("2026-11-29T09:00:00Z");
const empty = {
  revision: 1,
  cursor: "current",
  truncated: false,
  hasMore: false,
  nextPollMs: 0,
  events: [],
};
const event = { eventId: "one", timestamp: now.toISOString(), data: '{"result":"passed"}' };

it("bootstraps without a run and suppresses replayed IDs when the opaque cursor advances", () => {
  const initial = mcpWatchOutcome(empty, null, now);
  const delivered = mcpWatchOutcome(
    { ...empty, cursor: "next", events: [event] },
    initial.state,
    now,
  );
  const replayed = mcpWatchOutcome(
    { ...empty, cursor: null, events: [event] },
    delivered.state,
    now,
  );

  expect(initial).toMatchObject({ changed: false, state: { outcome: "baseline" } });
  expect(delivered).toMatchObject({ changed: true, batch: { events: [event] } });
  expect(replayed).toMatchObject({ changed: false, state: { mcp: { cursor: null } } });
});

it("runs with a gap notice when the server advances past events during reconnect", () => {
  const initial = mcpWatchOutcome(empty, null, now);
  const resumed = mcpWatchOutcome(
    { ...empty, cursor: "reset", truncated: true },
    initial.state,
    now,
  );

  expect(resumed.changed).toBe(true);
  expect(routineMcpEventNote(resumed.batch)).toContain("Some events may have been missed");
});

it("starts only on events that pass the condition, moving its cursor past the rest", () => {
  const initial = mcpWatchOutcome(empty, null, now);
  const failed = { ...event, eventId: "two", data: '{"result":"failed"}' };
  const filter = { where: { result: ["failed"] } };
  const quiet = mcpWatchOutcome(
    { ...empty, cursor: "next", events: [event] },
    initial.state,
    now,
    filter,
  );
  expect(quiet).toMatchObject({
    changed: false,
    state: {
      outcome: "unchanged",
      detail: "No new event matched the condition.",
      mcp: { cursor: "next" },
    },
  });
  const matched = mcpWatchOutcome(
    { ...empty, cursor: "after", events: [event, failed] },
    quiet.state,
    now,
    filter,
  );
  expect(matched).toMatchObject({ changed: true, batch: { events: [failed] } });
});

it("records a delivery gap without running when there is no confirmed match", () => {
  const initial = mcpWatchOutcome(empty, null, now);
  const filter = { where: { result: ["failed"] } };
  const result = mcpWatchOutcome(
    { ...empty, cursor: "next", truncated: true, events: [event] },
    initial.state,
    now,
    filter,
  );
  expect(result).toMatchObject({
    changed: false,
    state: { outcome: "unchanged", mcp: { cursor: "next" } },
  });
});

const paused = {
  from: new Date("2026-11-29T09:10:00Z"),
  until: new Date("2026-11-29T09:30:00Z"),
};
const later = new Date("2026-11-29T10:00:00Z");
const during = { ...event, eventId: "during", timestamp: "2026-11-29T18:20:00+09:00" };
const since = { ...event, eventId: "since", timestamp: paused.until.toISOString() };

it("takes a gap for the pause since it last read events, not for one before that", () => {
  const { state } = mcpWatchOutcome(empty, null, now);
  const reset = { ...empty, cursor: "reset", truncated: true };
  const explained = mcpWatchOutcome(reset, state, later, undefined, paused);
  expect(explained).toMatchObject({ changed: false, state: { outcome: "unchanged" } });

  // A check that failed once it ended read nothing, so the pause still explains the gap.
  const failed = { ...state, checkedAt: later.toISOString(), outcome: "failed" as const };
  expect(mcpWatchOutcome(reset, failed, later, undefined, paused).changed).toBe(false);

  const found = mcpWatchOutcome({ ...reset, events: [since] }, state, later, undefined, paused);
  expect(found).toMatchObject({ changed: true, batch: { events: [since], gap: false } });
  expect(mcpWatchOutcome(reset, explained.state, later, undefined, paused).changed).toBe(true);
});

it.each([
  ["reads past a pause's backlog in one check, so it does not hold up what came since", null],
  ["keeps the pages it read when a later one fails, so the next check goes on from there", 3],
])("%s", async (_name, failsAt) => {
  const { state } = mcpWatchOutcome(empty, null, now);
  const cursors: unknown[] = [];
  const poll = async (_routine: unknown, _event: unknown, previous?: { cursor: string | null }) => {
    cursors.push(previous?.cursor);
    if (cursors.length === failsAt) throw new McpEventRequestError("Too many requests", true, 429);
    const last = cursors.length === 3;
    const events = last ? [since] : [{ ...during, eventId: `during-${cursors.length}` }];
    return { ...empty, cursor: `page-${cursors.length}`, hasMore: !last, events };
  };
  const outcome = await checkRoutineMcpWatch(
    { poll, stillAuthorized: async () => true },
    { id: "r", spaceId: "s", userId: "u", botId: "b", watch: null, watchState: state },
    { serverId: "s", name: "mail", arguments: {} },
    later,
    undefined,
    paused,
  );
  expect(cursors).toEqual(["current", "page-1", "page-2"]);
  expect(outcome).toMatchObject(
    failsAt
      ? { changed: false, state: { mcp: { cursor: "page-2" } } }
      : { changed: true, batch: { events: [since] } },
  );
});
