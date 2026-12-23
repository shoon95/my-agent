import { bestEffort } from "@rakazo/logging/best-effort";
import {
  captureApiRequestContext,
  currentApiBase,
  currentSpaceSelectionGeneration,
  rpc,
} from "../api/api";
import { fetchServer } from "../api/server-headers";
import { currentSessionGeneration } from "../api/session";
import { refreshRpcQueries } from "../query/query";

type Held = { botId: string; spaceId: string; leaseId: string };
type NaverReply = Partial<Held> & {
  taskId?: string;
  error?: string;
  state?: "done" | "issued" | "handoff";
  password?: string;
  reason?: string;
};

/** 서버의 전용 네이버 브라우저에 요청한다. 로그인이 없거나 그사이 계정이나 공간이 바뀌면 null이다. */
export async function requestNaver(view: string, signal: AbortSignal, nonce?: string) {
  const ctx = await captureApiRequestContext();
  const current = () =>
    !signal.aborted &&
    ctx.sessionGeneration === currentSessionGeneration() &&
    ctx.apiBase === currentApiBase() &&
    ctx.selectionGeneration === currentSpaceSelectionGeneration();
  if (!current() || !ctx.headers.authorization) return null;
  const response = await fetchServer(
    ctx.apiBase + "/ext/moa/naver",
    {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        ...ctx.headers,
        "X-Personal": "1",
        "X-Naver-View": view,
        ...(nonce ? { "X-Naver-Nonce": nonce } : {}),
        "X-Moa-Mobile": "1",
        "Content-Type": "application/json",
      },
      body: "{}",
    },
    ctx.apiBase,
  );
  const data: NaverReply = await response.json();
  const space = ctx.headers["x-rakazo-space-id"];
  return {
    data,
    ok: response.ok,
    /** 서버가 사용자에게 보여 주라고 준 설명. */
    problem: response.status === 400 ? data.error : undefined,
    current,
    here: () => current() && (!space || space === data.spaceId),
    release: () =>
      bestEffort(
        "release the Naver browser",
        rpc(
          "computer/release",
          { botId: data.botId!, leaseId: data.leaseId! },
          { requestContext: ctx },
        ),
      ),
  };
}
type Reply = NonNullable<Awaited<ReturnType<typeof requestNaver>>>;

/** 서버가 쥐고 있던 화면을 사용자에게 연다. 열 수 없으면 제어권을 돌려준다. */
export async function openNaver(
  reply: Reply,
  name: string,
  push: (to: {
    pathname: "/computer";
    params: { botId: string; name: string; fromMail: string };
  }) => void,
) {
  const { botId, spaceId, leaseId } = reply.data;
  if (!botId || !spaceId || !leaseId) return false;
  let opened = false;
  try {
    if (!reply.here()) return false;
    void refreshRpcQueries("bots/list");
    push({ pathname: "/computer", params: { botId, name, fromMail: "1" } });
    opened = true;
    return true;
  } finally {
    if (!opened) await reply.release();
  }
}
