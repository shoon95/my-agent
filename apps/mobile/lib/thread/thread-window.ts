import type { ThreadScrollState } from "@rakazo/core";
import {
  isRetryableError,
  leaveThreadWindow,
  openThreadWindow,
  spaceAvailabilityGeneration,
  threadWindowMessages,
  waitForSpaceChange,
} from "@rakazo/core";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { captureApiRequestContext, rpc } from "../api/api";
import type { MobileSnapshot } from "../api/mobile-types";
import { isVerifiedScopeCurrent } from "../api/verified-scope";
import type { SavedChatsScope } from "../inbox/saved-chats";
import { liveSavedChatsScope } from "../inbox/saved-chats";
import type { ThreadScrollBehavior } from "./scroll/thread-scroll";
import type { ThreadJumpAnchor } from "./thread-jump";
import { transcriptRow } from "./thread-transcript";

/** The page a search jump pinned the chat to, until it rejoins the live thread. */
export type PinnedThreadWindow = {
  botId?: string;
  groupId?: string;
  messageId: string;
  threadId: string;
  newerCursor: number | null;
  coveredThroughSeq?: number;
  probeSeq?: number;
  /** Monotonic jump occurrence so re-jumping to the same message gets a fresh row layout. */
  jumpId?: number;
};

/** The chat screen's state that places it on a pinned page or on the live thread. */
export type ThreadWindow = {
  pinnedAroundRef: RefObject<PinnedThreadWindow | null>;
  jumpScrollTarget: RefObject<string | null>;
  jumpAnchor: RefObject<ThreadJumpAnchor>;
  jumpGeneration?: RefObject<number>;
  joinPinnedAfterLayout: RefObject<number | null>;
  expandedHistoryThread: RefObject<string | null>;
  scrollBehavior: RefObject<ThreadScrollBehavior>;
  snapRef: RefObject<MobileSnapshot | null>;
  setThreadScrollState: (state: ThreadScrollState) => void;
  commitSnap: (next: MobileSnapshot | null) => void;
};

export type ThreadJump = ThreadWindow & {
  jumpGeneration: RefObject<number>;
  activeBotId: RefObject<string | undefined>;
  activeGroupId: RefObject<string | undefined>;
  newerLoadFailed: RefObject<boolean>;
  pinnedScrollMetrics: RefObject<{ offset: number; viewport: number; content: number }>;
  snapshotOrigin: RefObject<SavedChatsScope | null>;
  setExpandedPeerMarkers: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setShowingSaved: (showing: boolean) => void;
  /** Shows the saved copy on disk when a jump fails on an otherwise blank chat. */
  showSavedFallback?: (scope: SavedChatsScope) => void;
};

/** Leaves a pinned page for the live thread, which mounts at the latest message. */
export function showLatestThread(thread: ThreadWindow) {
  const pinned = thread.pinnedAroundRef.current;
  if (thread.jumpGeneration) thread.jumpGeneration.current += 1;
  thread.pinnedAroundRef.current = null;
  thread.joinPinnedAfterLayout.current = null;
  thread.jumpScrollTarget.current = null;
  thread.jumpAnchor.current.release();
  thread.expandedHistoryThread.current = null;
  thread.scrollBehavior.current.jumpToLatest();
  // Clearing the pinned refs must render even when the snapshot and scroll flags are unchanged.
  thread.setThreadScrollState(thread.scrollBehavior.current.state());
  const snap = thread.snapRef.current;
  thread.commitSnap(snap && pinned ? leaveThreadWindow(snap, pinned.newerCursor) : snap);
}

type JumpTarget = { sideThreadId?: string; botId?: string; groupId?: string; messageId: string };

/** Pins the chat to a message it already holds, without asking the server; false when it is not. */
export function openLoadedMessage(jump: ThreadJump, target: JumpTarget): boolean {
  const snap = jump.snapRef.current;
  const holds = (messages: readonly { id: string }[]) =>
    messages.some((message) => message.id === target.messageId);
  if (!snap || !holds(snap.messages)) return false;
  // Past the open window's end the message is among the latest ones, which follow a gap.
  const newerCursor = jump.pinnedAroundRef.current?.newerCursor ?? null;
  const inWindow = holds(threadWindowMessages(snap.messages, newerCursor));
  jump.jumpGeneration.current += 1;
  pinToMessage(jump, target, snap, snap, () =>
    inWindow
      ? { snapshot: snap, newerCursor }
      : { snapshot: leaveThreadWindow(snap, newerCursor), newerCursor: null },
  );
  return true;
}

/** Opens the page around a message and pins the chat to it. */
export async function applyThreadMessageJump(
  jump: ThreadJump,
  target: JumpTarget,
  signal: AbortSignal,
) {
  const threadTarget = target.groupId
    ? { groupId: target.groupId }
    : { botId: target.botId!, sideThreadId: target.sideThreadId };
  jump.jumpGeneration.current += 1;
  const jumpId = jump.jumpGeneration.current;
  const isCurrent = () =>
    !signal.aborted &&
    jumpId === jump.jumpGeneration.current &&
    (!target.groupId || jump.activeGroupId.current === target.groupId) &&
    (!target.botId || jump.activeBotId.current === target.botId);
  let scope: SavedChatsScope | null;
  try {
    scope = await liveSavedChatsScope(signal);
  } catch (err) {
    if (!isCurrent()) return;
    jump.jumpAnchor.current.release();
    throw err;
  }
  if (!isCurrent()) return;
  if (!scope || !isVerifiedScopeCurrent(scope)) {
    jump.jumpAnchor.current.release();
    return;
  }
  // Reload the head and the requested window together after a pause so
  // a notification or search hit can still open at the original message.
  const load = () => {
    const options = captureApiRequestContext(scope.spaceId).then((requestContext) => ({
      signal,
      requestContext,
    }));
    return Promise.allSettled([
      options.then((context) => rpc("threads/get", threadTarget, context)),
      options.then((context) =>
        rpc(
          "threads/messages",
          {
            ...threadTarget,
            around: { messageId: target.messageId },
          },
          context,
        ),
      ),
    ]);
  };
  let seen = spaceAvailabilityGeneration();
  let [snapResult, pageResult] = await load();
  while (isCurrent() && isVerifiedScopeCurrent(scope)) {
    const resume =
      (pageResult.status === "rejected"
        ? waitForSpaceChange(pageResult.reason, seen, signal)
        : undefined) ??
      (snapResult.status === "rejected" &&
      (pageResult.status === "fulfilled" || isRetryableError(pageResult.reason))
        ? waitForSpaceChange(snapResult.reason, seen, signal)
        : undefined);
    if (!resume) break;
    await resume;
    if (!isCurrent() || !isVerifiedScopeCurrent(scope)) return;
    seen = spaceAvailabilityGeneration();
    [snapResult, pageResult] = await load();
  }
  // The generation check drops a jump superseded by a newer tap, a thread-only open, a clear,
  // or a chat switch — including failures, so stale errors never overwrite a newer jump.
  if (!isCurrent() || !isVerifiedScopeCurrent(scope)) return;
  if (snapResult.status === "rejected" || pageResult.status === "rejected") {
    jump.jumpAnchor.current.release();
    if (snapResult.status === "fulfilled") {
      jump.expandedHistoryThread.current = null;
      jump.pinnedAroundRef.current = null;
      jump.jumpScrollTarget.current = null;
      jump.newerLoadFailed.current = false;
      jump.joinPinnedAfterLayout.current = null;
      jump.setThreadScrollState(jump.scrollBehavior.current.state());
      jump.snapshotOrigin.current = scope;
      jump.commitSnap(snapResult.value);
      jump.setShowingSaved(false);
      throw pageResult.status === "rejected"
        ? pageResult.reason
        : new Error("Could not open message");
    }
    if (!jump.pinnedAroundRef.current) jump.jumpScrollTarget.current = null;
    jump.showSavedFallback?.(scope);
    throw pageResult.status === "rejected" ? pageResult.reason : snapResult.reason;
  }
  const snap = snapResult.value;
  const page = pageResult.value;
  jump.snapshotOrigin.current = scope;
  pinToMessage(jump, target, snap, page, () => openThreadWindow(snap, page));
  jump.setShowingSaved(false);
}

/**
 * Commits the window `open` gives, pinned to the row that draws the message, or just `snap` when
 * `page` lacks it.
 */
function pinToMessage(
  jump: ThreadJump,
  target: JumpTarget,
  snap: MobileSnapshot,
  page: Pick<MobileSnapshot, "threadId" | "messages">,
  open: () => { snapshot: MobileSnapshot; newerCursor: number | null },
) {
  const opened = page.messages.some((message) => message.id === target.messageId) ? open() : null;
  const next = opened?.snapshot ?? snap;
  const row = opened && transcriptRow(next.messages, target.messageId);
  jump.expandedHistoryThread.current = opened ? page.threadId : null;
  jump.pinnedAroundRef.current = row
    ? {
        ...(target.groupId ? { groupId: target.groupId } : { botId: target.botId }),
        messageId: row.messageId,
        threadId: page.threadId,
        newerCursor: opened.newerCursor,
        jumpId: jump.jumpGeneration.current,
      }
    : null;
  jump.jumpAnchor.current.begin(row?.messageId ?? null);
  jump.jumpScrollTarget.current = row?.messageId ?? null;
  jump.newerLoadFailed.current = false;
  jump.joinPinnedAfterLayout.current = null;
  jump.pinnedScrollMetrics.current = { offset: 0, viewport: 0, content: 0 };
  // Publish the jump refs even when the opened snapshot is already visible.
  jump.setThreadScrollState(jump.scrollBehavior.current.state());
  // A reply folded under its peer marker is only drawn once the marker is expanded.
  const markerId = row?.markerId;
  if (markerId) {
    jump.setExpandedPeerMarkers((expanded) =>
      expanded.has(markerId) ? expanded : new Set(expanded).add(markerId),
    );
  }
  jump.commitSnap(next);
}

/** Provider recovery belongs to the live end; a page with newer messages still to load hides it. */
export function liveEndRunError<T>(runError: T | null, pinnedNewerCursor: number | null): T | null {
  return pinnedNewerCursor === null ? runError : null;
}
