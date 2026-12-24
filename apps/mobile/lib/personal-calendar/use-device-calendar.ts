import type { NativeCalendarRequest } from "@rakazo/contracts";
import { serveNativeRequests } from "@rakazo/core";
import { useEffect, useRef } from "react";
import { captureApiRequestContext, currentApiBase, rpc, selectedSpaceId } from "../api/api";
import { useSpaceChanges } from "../api/roster-signals";
import { currentSessionGeneration } from "../api/session";
import { currentActive, useAppActive } from "../platform/app-foreground";
import { reportMobileError } from "../platform/monitoring";
import { allowedRunBots, answersForAllowedRun, forgetAllowedRuns } from "./allowed-runs";
import { nativeCalendarDeviceKey } from "./device-calendar-key";
import { prepareDeviceRequest } from "./device-requests";

let presenting = false;
let queuedRead: (() => void) | undefined;

const reportFailure = (error: unknown) => reportMobileError(error, "rpc.transport");

/** An open chat answers everything its bot asks this phone for. */
export function useDeviceCalendar(botId: string | undefined, focused: boolean) {
  useServing(focused ? botId : undefined, (signal) => serve(botId!, signal));
}

/** The approvals screen answers for the runs allowed on it, whose chats are not open. */
export function useAllowedRunRequests(focused: boolean) {
  useEffect(() => forgetAllowedRuns, []);
  useServing(focused ? "approvals" : undefined, async (signal) => {
    for (const botId of allowedRunBots())
      await serve(botId, signal, answersForAllowedRun).catch(reportFailure);
  });
}

/** Runs `serveAll` for the screen named by `place` whenever something may wait for this phone. */
function useServing(place: string | undefined, serveAll: (signal: AbortSignal) => Promise<void>) {
  const active = useAppActive();
  const enabled = Boolean(place && nativeCalendarDeviceKey());
  const target = useRef<{ serveAll: typeof serveAll; controller: AbortController }>(undefined);
  const read = () => {
    const visit = target.current;
    if (!visit || !currentActive()) return;
    if (presenting) {
      queuedRead = read;
      return;
    }
    presenting = true;
    void visit
      .serveAll(visit.controller.signal)
      .catch(reportFailure)
      .finally(() => {
        presenting = false;
        const next = queuedRead;
        queuedRead = undefined;
        next?.();
      });
  };
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    target.current = { serveAll, controller };
    return () => {
      controller.abort();
      target.current = undefined;
    };
  }, [place, enabled]);
  useEffect(() => {
    if (active) read();
  }, [active, enabled, place]);
  useSpaceChanges("nativeCalendar", read, enabled);
}

async function serve(
  botId: string,
  signal: AbortSignal,
  answers: (request: NativeCalendarRequest) => boolean = () => true,
) {
  const deviceKey = nativeCalendarDeviceKey();
  if (!deviceKey) return;
  const session = currentSessionGeneration();
  const endpoint = currentApiBase();
  const space = selectedSpaceId();
  const sameSession = () =>
    endpoint === currentApiBase() &&
    space === selectedSpaceId() &&
    session === currentSessionGeneration();
  const current = () => sameSession() && !signal.aborted && currentActive();
  const requestContext = await captureApiRequestContext();
  if (!current()) return;
  const options = { requestContext, skipSpaceAuthRecovery: true };
  return serveNativeRequests({
    deviceKey,
    current,
    pending: async () => {
      const read = { ...options, signal };
      const waiting = await rpc("threads/nativeCalendarPending", { botId, deviceKey }, read);
      return waiting.filter(answers);
    },
    prepare: ({ operation }, active) => prepareDeviceRequest(operation, active),
    claim: (ids) => rpc("threads/nativeCalendarClaim", ids, { ...options, signal }),
    report: async (input) => {
      if (sameSession()) await rpc("threads/nativeCalendarResult", input, options);
    },
    failed: (error) =>
      reportMobileError(new Error("Device calendar request failed"), "rpc.transport", {
        errorType: error instanceof Error ? error.name : "unknown",
      }),
  });
}
