import { useTimeout } from "@rakazo/chat-ui/hooks";
import {
  chatFindMatcher,
  isAbandonedRequest,
  normalizeSpaceSearchQuery,
  selectableMessageText,
  threadWindowMessages,
} from "@rakazo/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isServerReachable, rpc, subscribeServerReachable } from "../api/api";
import type { MobileMessage } from "../api/mobile-types";
import { loadFailureKind } from "../api/user-error";
import type { ThreadHistory } from "./thread-history";

const SEARCH_DELAY_MS = 250;

export type ChatFindProps = {
  target: { botId?: string; groupId?: string; sideThreadId?: string };
  history: ThreadHistory;
  /** Its open page is searched in place of the whole chat when the server cannot be asked. */
  loadedMessages: readonly MobileMessage[];
  readingMessageId: () => string | null;
  openMessage: (messageId: string) => void;
  showLatest: () => void;
};

type Matches = {
  /** Newest first. */
  ids: readonly string[];
  more: boolean;
  /** Why only the loaded messages were searched. */
  loadedOnly?: "offline" | "failed";
};

function loadedMatches(messages: readonly MobileMessage[], query: string): string[] {
  const matches = chatFindMatcher(query);
  return messages
    .filter((message) => {
      const files = message.blocks.flatMap((block) =>
        block.kind === "file" || block.kind === "image" ? [block.name] : [],
      );
      return matches?.([selectableMessageText(message), ...files].join("\n"));
    })
    .map((message) => message.id)
    .reverse();
}

/** Finds text in the open chat and moves between the messages that show it. */
export function useChatFind({
  target,
  history,
  loadedMessages,
  readingMessageId,
  openMessage,
  showLatest,
}: ChatFindProps) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<(Matches & { index: number }) | null>(null);
  const sought = normalizeSpaceSearchQuery(query);
  const search = useRef<AbortController | null>(null);
  const reachable = useSyncExternalStore(subscribeServerReachable, isServerReachable);
  const latest = useRef({ loadedMessages, found });
  latest.current = { loadedMessages, found };
  /** Where the chat was before the first match opened; a null message is the latest one. */
  const origin = useRef<{ messageId: string | null } | null>(null);

  useEffect(() => {
    setFound(null);
    searchedAgain.current = false;
    return () => search.current?.abort();
  }, [sought]);

  useTimeout(() => void find(), sought ? SEARCH_DELAY_MS : null, sought);

  // Searches the whole chat once the lost connection is back. Only once for each query: when just
  // the search fails, every other request that gets through says the connection is back.
  const searchedAgain = useRef(false);
  useEffect(() => {
    if (!reachable || found?.loadedOnly !== "offline" || searchedAgain.current) return;
    searchedAgain.current = true;
    void find();
  }, [reachable, found?.loadedOnly]);

  /** Not the latest messages past a gap: opening one drops the page on screen. */
  function openPage() {
    const newerCursor = history.pinnedAroundRef.current?.newerCursor ?? null;
    return threadWindowMessages(latest.current.loadedMessages, newerCursor);
  }

  async function find() {
    search.current?.abort();
    const abort = new AbortController();
    const { signal } = abort;
    search.current = abort;
    const connected = isServerReachable();
    const matches = await rpc("threads/find", { ...target, q: sought }, { signal }).then(
      ({ messageIds, more }): Matches => ({ ids: messageIds, more }),
      (error: unknown): Matches => ({
        ids: loadedMatches(openPage(), sought),
        more: false,
        // A timeout while connected is a slow search, which every reconnect would repeat.
        loadedOnly:
          loadFailureKind(error) === "offline" && !(connected && isAbandonedRequest(error))
            ? "offline"
            : "failed",
      }),
    );
    if (signal.aborted) return;
    // Searching again stays at the match on screen.
    const shown = latest.current.found;
    const index = matches.ids.indexOf(shown?.ids[shown.index] ?? "");
    if (index < 0) show(matches, 0);
    else setFound({ ...matches, index });
  }

  function show(matches: Matches, index: number) {
    setFound({ ...matches, index });
    const messageId = matches.ids[index];
    if (!messageId) return;
    origin.current ??= { messageId: readingMessageId() };
    openMessage(messageId);
  }

  /** Moves to the next older match, or a newer one with -1, and around at either end. */
  function step(by: 1 | -1) {
    if (!found?.ids.length) return;
    show(found, (found.index + by + found.ids.length) % found.ids.length);
  }

  /** Puts the chat back where it was, unless the reader has already left the matches. */
  function goBack() {
    const from = origin.current;
    const atMatch = history.pinnedAroundRef.current || history.jumpAnchor.current.holds();
    if (!from || !atMatch) return;
    if (from.messageId) openMessage(from.messageId);
    else showLatest();
  }

  return { query, setQuery, searching: Boolean(sought) && !found, found, step, goBack };
}
