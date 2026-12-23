import { t } from "@lingui/core/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useEffect, useSyncExternalStore } from "react";
import { sideChatKind } from "./side-chat-kind";

/** `here`: 이 화면에서 지웠고 서버가 받았다. 나머지는 지워졌는지 볼 수 없게 됐는지 모른다. */
type SideChatEnd = "here" | "elsewhere";

const ends = new Map<string, SideChatEnd>();
const watchers = new Set<() => void>();

function subscribe(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/** 임시 대화가 끝난 것을 어느 길로 알든 이것을 부른다. 연 화면이 없으면(`shown`) 적지 않고, 열 때 묻는다. */
export function endSideChat(id: string, end: SideChatEnd = "elsewhere", shown = true) {
  // 직접 지운 것은 뒤늦은 404가 와도 지운 것이다.
  if (shown && ends.get(id) !== "here") ends.set(id, end);
  for (const watcher of watchers) watcher();
  const dismissed = import("../notifications/live-notifications").then((shown) =>
    shown.dismissThreadNotifications({ threadId: id }),
  );
  void bestEffort("dismiss an ended chat's notifications", dismissed);
}

export function useSideChatEnd(id: string | undefined): SideChatEnd | undefined {
  return useSyncExternalStore(subscribe, () => (id ? ends.get(id) : undefined));
}

/** 끝난 화면을 떠나면 잊는다. 다시 열면 서버에 다시 묻는다. */
export function useForgetSideChatEnd(id: string) {
  const forget = () => {
    if (ends.delete(id)) for (const watcher of watchers) watcher();
  };
  useEffect(() => forget, [id]);
}

/** 서버에 끝내 달라고 하고, 어떻게 끝났는지 돌려준다. 실패를 던져야 대화가 남은 채 끝난 것으로 보이지 않는다. */
export async function closeSideChat(
  id: string,
  request: () => Promise<unknown>,
  failed: (error: unknown) => void,
): Promise<SideChatEnd> {
  try {
    await request();
    return "here";
  } catch (error) {
    if (isMissingSideChat(id, error)) return "elsewhere";
    failed(error);
    throw error;
  }
}

/** 끝난 화면에 머물 까닭이 없는지. 그 위에 연 화면이 있으면 그 화면을 닫게 되므로 그대로 둔다. */
export const leavesEndedChat = (end?: SideChatEnd, text?: string, focused?: boolean) =>
  end === "here" && text === "" && focused;

/** 보통 곁가지로 알던 대화가 없다는 답은 다른 대화처럼 오류로 보인다. */
export function isMissingSideChat(id: string | undefined, error: unknown): id is string {
  return (
    id !== undefined &&
    sideChatKind(id) !== "ordinary" &&
    (error as { code?: unknown } | null)?.code === "NOT_FOUND"
  );
}

/** 이 대화를 읽다 받은 오류가 "없는 대화"면 끝난 것으로 적는다. */
export function noteMissingSideChat(id: string | undefined, error: unknown) {
  if (isMissingSideChat(id, error)) endSideChat(id);
}

export const endedChatText = (end?: SideChatEnd) =>
  end === "here" ? t`Deleted` : t`This chat was deleted or is no longer available.`;

export const cancelOr = <Action>(action: Action) => [
  { text: t`Cancel`, style: "cancel" as const },
  action,
];

/** 끝난 대화가 돌려준 글을 복사하는 단추. */
export const copyReturnedText = (text: string) => ({
  text: t`Copy`,
  onPress: () =>
    bestEffort(
      "copy the text of an ended chat",
      import("expo-clipboard").then((clipboard) => clipboard.setStringAsync(text)),
    ),
});
