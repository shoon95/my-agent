import { groupsArchivedWithBot } from "@rakazo/core";
import { useSyncExternalStore } from "react";
import { captureApiRequestContext, rpc } from "../../api/api";
import { currentSessionGeneration } from "../../api/session";
import { notifyInboxChanged } from "../inbox-changes";
import type { InboxChatKind } from "../inbox-swipe";
import { loadArchivedChats, notifyArchivedChatsChanged } from "./archived-chats";

/** 읽고 되돌리기를 누를 만큼 보여 준 뒤 사라진다. */
export const ARCHIVE_NOTICE_MS = 8_000;

export type ArchiveNotice = {
  kind: InboxChatKind;
  name: string;
  /** 봇과 함께 보관함으로 옮겨진 그룹 수. */
  groups: number;
  undo: () => Promise<void>;
};

let shown: ArchiveNotice | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let latest = 0;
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

/** 방금 보관한 대화를 대화 목록 아래에 알린다. 보관은 이미 끝났으므로 여기서 실패해도 조용히 넘긴다. */
export async function announceArchived(
  kind: InboxChatKind,
  chat: { id: string; name: string },
  spaceId?: string,
): Promise<void> {
  latest += 1;
  const request = latest;
  try {
    const requestContext = await captureApiRequestContext(spaceId);
    const session = requestContext.sessionGeneration;
    const groups =
      kind === "bot"
        ? groupsArchivedWithBot(chat.id, await loadArchivedChats(undefined, requestContext)).length
        : 0;
    // 그 사이 다른 대화를 보관했거나 계정이 바뀌었으면 이 안내는 버린다.
    if (request !== latest || session !== currentSessionGeneration()) return;
    show({
      kind,
      name: chat.name,
      groups,
      undo: async () => {
        dismissArchiveNotice();
        const options = { requestContext, skipSpaceAuthRecovery: true };
        if (kind === "bot") await rpc("bots/restore", { botId: chat.id }, options);
        else await rpc("groups/restore", { groupId: chat.id }, options);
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
      return () => listeners.delete(listener);
    },
    () => shown,
  );
}
