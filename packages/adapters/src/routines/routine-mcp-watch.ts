import { createHash } from "node:crypto";
import type {
  McpRoutineEvent,
  RoutineEventFilter,
  StoredRoutineWatchState,
} from "@rakazo/contracts";
import { StoredRoutineWatchStateSchema } from "@rakazo/contracts";
import type { RoutineEvent } from "@rakazo/core";
import { eventPassesFilter, jsonEventField } from "@rakazo/core";
import type { RoutinePause } from "@rakazo/db";
import { inRoutinePause, readJsonColumn } from "@rakazo/db";
import type { McpEventClient } from "../mcp/events/event-client.js";
import { isMcpEventRetryable, McpEventRequestError } from "../mcp/events/event-client.js";
import type { RoutineWatchTarget } from "./routine-watch.js";
import { RoutineWatchError, RoutineWatchRetry } from "./routine-watch-errors.js";

export type RoutineMcpEvents = Pick<McpEventClient, "poll" | "stillAuthorized">;

/** Pages of events from a pause one check reads past; more of them wait for the next check. */
const MAX_PAUSED_PAGES = 10;

export async function checkRoutineMcpWatch(
  client: RoutineMcpEvents | undefined,
  routine: RoutineWatchTarget,
  event: McpRoutineEvent | undefined,
  now: Date,
  filter?: RoutineEventFilter,
  pause: RoutinePause | null = null,
) {
  if (!client || !event) throw new RoutineWatchError("MCP events are unavailable.");
  const previous = storedRoutineWatchState(routine);
  try {
    const read = async (from: StoredRoutineWatchState | null) =>
      mcpWatchOutcome(await client.poll(routine, event, from?.mcp), from, now, filter, pause);
    let outcome = await read(previous);
    // A long pause's events would otherwise hold up what came since by a check for each page.
    for (let page = 1; outcome.morePaused && page < MAX_PAUSED_PAGES; page++) {
      try {
        outcome = await read(outcome.state);
      } catch (error) {
        // The pages before this one stay read, so the next check goes on from here.
        if (isMcpEventRetryable(error)) break;
        throw error;
      }
    }
    return outcome;
  } catch (error) {
    if (isMcpEventRetryable(error)) {
      throw new RoutineWatchRetry(
        error instanceof McpEventRequestError ? error.message : "Could not check for MCP events.",
      );
    }
    if (error instanceof McpEventRequestError) throw new RoutineWatchError(error.message);
    throw error;
  }
}

export function storedRoutineWatchState(routine: { id: string; watchState: unknown }) {
  return readJsonColumn(
    StoredRoutineWatchStateSchema.nullable(),
    routine.watchState,
    { table: "routines", column: "watchState", id: routine.id },
    "reject",
  );
}

/** What a check records when events came but none the condition asks for. */
const NO_MATCHING_EVENT = "No new event matched the condition.";

/** An event's payload as a condition reads it: its fields when it is a JSON object. */
function mcpRoutineEvent(data: string): RoutineEvent {
  try {
    const value: unknown = JSON.parse(data);
    return { text: data, field: (name) => jsonEventField(value, name) };
  } catch {
    return { text: data };
  }
}

type Poll = Awaited<ReturnType<McpEventClient["poll"]>>;
export type RoutineMcpEventBatch = {
  events: Poll["events"];
  gap: boolean;
};

/**
 * The cursor and recent event IDs commit with the run, so replay after an interrupted check is safe.
 * With a condition, only events that pass it start the run; the rest are still marked seen and the
 * cursor moves past them, as past those from while the owner had all their routines paused. The
 * protocol gives every event its time, and a batch without one is refused before this.
 */
export function mcpWatchOutcome(
  poll: Poll,
  previous: StoredRoutineWatchState | null,
  now: Date,
  filter?: RoutineEventFilter,
  pause: RoutinePause | null = null,
) {
  const sameRevision = previous?.mcp?.revision === poll.revision;
  const seen = new Set(sameRevision ? previous?.mcp?.seen : []);
  const events: Poll["events"] = [];
  let skipped = 0;
  let paused = 0;
  for (const event of poll.events) {
    const id = createHash("sha256").update(event.eventId).digest("base64url");
    if (seen.has(id)) continue;
    seen.add(id);
    if (inRoutinePause(pause, new Date(event.timestamp))) paused++;
    else if (!filter || eventPassesFilter(filter, mcpRoutineEvent(event.data))) events.push(event);
    else skipped++;
  }
  const missed = poll.truncated || Boolean(previous?.mcp && !sameRevision);
  const readAt = previous?.mcp?.readAt ?? previous?.checkedAt;
  // A pause since the last read explains what was missed, and that is not made up for.
  const gap = missed && !(pause && readAt && (!pause.until || pause.until > new Date(readAt)));
  const changed = events.length > 0 || (!filter && gap);
  const state: StoredRoutineWatchState = {
    checkedAt: now.toISOString(),
    outcome: changed ? "changed" : sameRevision || missed || skipped ? "unchanged" : "baseline",
    fingerprint: null,
    detail: missed
      ? "Some MCP events may have been missed."
      : skipped && !changed
        ? NO_MATCHING_EVENT
        : null,
    mcp: {
      revision: poll.revision,
      cursor: poll.cursor,
      seen: [...seen].slice(-256),
      readAt: now.toISOString(),
    },
  };
  return {
    changed,
    state,
    batch: { events, gap },
    delayMs: poll.nextPollMs,
    morePaused: !changed && paused > 0 && poll.hasMore,
  };
}
