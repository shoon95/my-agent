import { serveNativeRequests } from "@rakazo/core";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { captureApiRequestContext, currentApiBase, rpc, selectedSpaceId } from "../api/api";
import { useSpaceChanges } from "../api/roster-signals";
import { currentSessionGeneration } from "../api/session";
import { useAppActive } from "../platform/app-foreground";
import { reportMobileError } from "../platform/monitoring";
import { nativeCalendarDeviceKey } from "./device-calendar-key";
import { prepareDeviceRequest } from "./device-requests";

let presenting = false;
let queuedRead: (() => void) | undefined;

export function useDeviceCalendar(botId: string | undefined, focused: boolean) {
  const active = useAppActive();
  const enabled = Boolean(botId && focused && nativeCalendarDeviceKey());
  const target = useRef<{ botId: string; controller: AbortController } | undefined>(undefined);
  const read = () => {
    const visit = target.current;
    if (!visit || AppState.currentState !== "active") return;
    if (presenting) {
      queuedRead = read;
      return;
    }
    presenting = true;
    void serve(visit.botId, visit.controller.signal)
      .catch((error: unknown) => reportMobileError(error, "rpc.transport"))
      .finally(() => {
        presenting = false;
        const next = queuedRead;
        queuedRead = undefined;
        next?.();
      });
  };
  useEffect(() => {
    if (!botId || !enabled) return;
    const controller = new AbortController();
    target.current = { botId, controller };
    return () => {
      controller.abort();
      target.current = undefined;
    };
  }, [botId, enabled]);
  useEffect(() => {
    if (active) read();
  }, [active, enabled, botId]);
  useSpaceChanges("nativeCalendar", read, enabled);
}

async function serve(botId: string, signal: AbortSignal) {
  const deviceKey = nativeCalendarDeviceKey();
  if (!deviceKey) return;
  const session = currentSessionGeneration();
  const endpoint = currentApiBase();
  const space = selectedSpaceId();
  const sameSession = () =>
    endpoint === currentApiBase() &&
    space === selectedSpaceId() &&
    session === currentSessionGeneration();
  const current = () => sameSession() && !signal.aborted && AppState.currentState === "active";
  const requestContext = await captureApiRequestContext();
  if (!current()) return;
  const options = { requestContext, skipSpaceAuthRecovery: true };
  return serveNativeRequests({
    deviceKey,
    current,
    pending: () =>
      rpc("threads/nativeCalendarPending", { botId, deviceKey }, { ...options, signal }),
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
