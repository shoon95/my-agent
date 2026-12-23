import { captureApiRequestContext, currentApiBase, fetchMobileJson } from "../api/api";
import { fetchServer } from "../api/server-headers";
import { currentSessionGeneration } from "../api/session";
import { meetingSignals } from "./meeting-signals";

export class ActionError extends Error {}
/** 폰에서 비밀번호를 받는 20초와 네이버 접속 38초를 더한 것보다 길게 기다린다. */
export const mailTimeout = 70_000;
export async function requestPersonal<T>(
  generation: number,
  path: string,
  action?: object,
  timeoutMs?: number,
) {
  const context = await captureApiRequestContext(null);
  const active = () =>
    context.sessionGeneration === generation &&
    currentSessionGeneration() === generation &&
    context.apiBase === currentApiBase();
  if (!active() || !context.headers.authorization) throw Error("login");

  const { response, body } = await fetchMobileJson<T | null>(
    context.apiBase + "/ext/moa/" + path,
    {
      headers: {
        ...context.headers,
        "x-moa-mobile": "1",
        "x-personal": "1",
        "content-type": "application/json",
      },
      redirect: "error",
      method: action ? "POST" : "GET",
      body: action ? JSON.stringify(action) : undefined,
    },
    null,
    context.apiBase,
    "rpc",
    timeoutMs,
  );
  if (!active() || response.status === 403) throw Error("login");
  if (
    response.status === 400 &&
    body &&
    typeof body === "object" &&
    "error" in body &&
    typeof body.error === "string"
  )
    throw new ActionError(body.error);
  if (!response.ok || !body) throw Error("request");
  return body;
}

export function onPersonalChange(generation: number, load: () => void) {
  let current = true;
  const controller = new AbortController();
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  async function subscribe() {
    try {
      const ctx = await captureApiRequestContext(null);
      const active = () =>
        current &&
        generation === currentSessionGeneration() &&
        ctx.sessionGeneration === generation &&
        ctx.apiBase === currentApiBase();
      if (!active() || !ctx.headers.authorization) return;
      const res = await fetchServer(
        ctx.apiBase + "/ext/moa/events",
        {
          method: "GET",
          redirect: "error",
          signal: controller.signal,
          headers: { ...ctx.headers, "x-moa-mobile": "1", accept: "text/event-stream" },
        },
        ctx.apiBase,
      );
      if (!res.ok || !res.body || !active()) {
        await res.body?.cancel();
        if (res.status === 401 || res.status === 403) {
          void load();
          return;
        }
        throw Error("Meeting stream unavailable");
      }
      const read = meetingSignals();
      const reader = res.body.getReader();
      try {
        while (active()) {
          const event = await reader.read();
          if (event.done) break;
          if (active() && read(event.value)) void load();
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      if (!current) return;
    }
    if (current) reconnect = setTimeout(() => void subscribe(), 5000);
  }
  void subscribe();
  return () => {
    current = false;
    controller.abort();
    clearTimeout(reconnect);
  };
}
