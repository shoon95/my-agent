import { groupsArchivedWithBot } from "@rakazo/core";
import { useSyncExternalStore } from "react";
import { captureApiRequestContext, rpc } from "../../api/api";
import { currentSessionGeneration, subscribeSessionGeneration } from "../../api/session";
import { notifyInboxChanged } from "../inbox-changes";
import type { InboxChatKind } from "../inbox-swipe";
import { loadArchivedChats, notifyArchivedChatsChanged } from "./archived-chats";

/** 읽고 되돌리기를 누를 만큼 보여 준 뒤 사라진다. */
export const ARCHIVE_NOTICE_MS = 8_000;

export type ArchiveNotice = {
  kind: InboxChatKind;
  id: string;
  name: string;
  /** 봇과 함께 보관함으로 옮겨진 그룹. */
  groupIds: string[];
  spaceId?: string;
  session: number;
  undo: () => Promise<void>;
};

let shown: ArchiveNotice | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let latest = 0;
let holds = 0;
// 준비 중이던 안내가 뒤늦게 지워진 대화를 가리키지 않도록 지운 대화를 기억한다.
const removed = new Set<string>();
const listeners = new Set<() => void>();

function show(notice: ArchiveNotice | null) {
  clearTimeout(timer);
  shown = notice;
  if (notice) timer = setTimeout(() => show(null), ARCHIVE_NOTICE_MS);
  for (const listener of listeners) listener();
}

export function dismissArchiveNotice() {
  latest += 1;
  show(null);
}

/** 지워진 대화의 안내를 없애고, 다른 안내에서는 함께 지워진 그룹만 뺀다. */
export function dropArchiveNoticeOf(removedIds: readonly string[]) {
  for (const id of removedIds) removed.add(id);
  if (!shown) return;
  if (removed.has(shown.id)) return show(null);
  // 남은 시간은 그대로 둔다.
  shown = { ...shown, groupIds: shown.groupIds.filter((id) => !removed.has(id)) };
  for (const listener of listeners) listener();
}

/** 봇 지우기를 묻는 동안 안내를 감춘다. 그사이 되돌리면 함께 지워진다고 알린 그룹이 달라진다. */
export function holdArchiveNotice(): () => void {
  const change = (by: number) => {
    holds += by;
    for (const listener of listeners) listener();
  };
  let held = true;
  change(1);
  return () => {
    if (held) change(-1);
    held = false;
  };
}

/**
 * 방금 보관한 대화를 대화 목록 아래에 알린다. 보관은 이미 끝났으므로 여기서 실패해도 조용히 넘긴다.
 * `archivedIn`은 보관을 요청하기 전에 읽은 로그인과 공간이다. 그 뒤에 계정이 바뀌면 알리지 않는다.
 */
export async function announceArchived(
  kind: InboxChatKind,
  chat: { id: string; name: string },
  { session, spaceId }: { session: number; spaceId?: string },
): Promise<void> {
  // 이전 계정의 늦은 응답이 지금 계정의 안내를 버리지 않게 먼저 거른다.
  if (session !== currentSessionGeneration()) return;
  latest += 1;
  const request = latest;
  try {
    const requestContext = await captureApiRequestContext(spaceId);
    const groupIds =
      kind === "bot"
        ? groupsArchivedWithBot(chat.id, await loadArchivedChats(undefined, requestContext)).map(
            ({ id }) => id,
          )
        : [];
    // 그 사이 다른 대화를 보관했거나 계정이 바뀌었으면 이 안내는 버린다.
    if (
      request !== latest ||
      removed.has(chat.id) ||
      requestContext.sessionGeneration !== session ||
      session !== currentSessionGeneration()
    )
      return;
    show({
      kind,
      id: chat.id,
      name: chat.name,
      groupIds: groupIds.filter((id) => !removed.has(id)),
      spaceId,
      session,
      undo: async () => {
        // 이 안내만 닫는다. 그 뒤에 보관한 대화의 안내는 준비되는 대로 뜬다.
        if (shown?.id === chat.id) show(null);
        const options = { requestContext, skipSpaceAuthRecovery: true };
        if (kind === "bot") await rpc("bots/restore", { botId: chat.id }, options);
        else await rpc("groups/restore", { groupId: chat.id, groupOnly: true }, options);
        notifyArchivedChatsChanged();
        notifyInboxChanged();
      },
    });
  } catch {
    // 안내를 못 띄워도 보관함에서 되돌릴 수 있다.
  }
}

export function useArchiveNotice(): ArchiveNotice | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      const unsubscribe = subscribeSessionGeneration(listener);
      return () => {
        listeners.delete(listener);
        unsubscribe();
      };
    },
    // 계정이 바뀌면 이전 계정의 대화 이름을 보여 주지 않는다.
    () => (!holds && shown?.session === currentSessionGeneration() ? shown : null),
  );
}
