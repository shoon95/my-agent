import { useTimeout } from "@rakazo/chat-ui/hooks";
import { isRetryableError, isServerUnreachable } from "@rakazo/core";
import { useMemo, useState } from "react";
import { useSpaceChanges } from "../api/roster-signals";
import { useAppForeground } from "../platform/app-foreground";
import { endSideChat } from "./side-chat-end";

/**
 * 열어 둔 임시 대화가 다른 기기에서 끝나거나 시간이 다 됐는지 본다. 어느 쪽이든 대화를 다시 읽고,
 * 없는 대화라는 답은 `refresh`가 끝난 것으로 적는다. 지난 메시지를 펼쳐 두면 평소의 다시 읽기는 쉰다.
 * 보통 곁가지에는 `id`를 넘기지 않는다.
 */
export function useSideChatWatch(
  id: string | undefined,
  until: string | null | undefined,
  refresh: () => Promise<unknown>,
) {
  const [failed, setFailed] = useState(0);
  const end = until ? Date.parse(until) : Number.NaN;
  const failure = (error: unknown) => {
    const over = Date.now() >= end && isServerUnreachable(error);
    if (id && over) endSideChat(id);
    setFailed((count) => (!over && isRetryableError(error) ? count + 1 : 0));
  };
  const check = () => void refresh().then(() => setFailed(0), failure);
  useSpaceChanges("sideChats", check, Boolean(id));
  const foreground = useAppForeground();
  const left = useMemo(
    () => (id && end && foreground ? Math.max(0, end - Date.now()) : null),
    [id, end, foreground],
  );
  // 읽히면 폰의 시계가 빠른 것이다. 서버가 지우면 평소의 다시 읽기가 안다.
  useTimeout(check, left);
  useTimeout(check, failed && foreground ? Math.min(2 ** failed, 60) * 1000 : null, failed);
}
