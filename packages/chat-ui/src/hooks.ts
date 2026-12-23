export { useAppConnectAccount, useOAuthClientSignIn } from "./app-connect-account.js";
export { usePageRoutineConfirmation } from "./page-routine-action.js";

import type {
  AnalyticsSurface,
  StarterCreditRecoveryInput,
  WaitingApproval,
} from "@rakazo/contracts";
import type { ListSearchOptions, VoiceChatGroup } from "@rakazo/core";
import { listSearch, voiceChatDuration } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

/** Mount with the recovery button. A quick tap can precede the impression response. */
export function useStarterCreditRecovery(
  surface: AnalyticsSurface | undefined,
  send: (input: StarterCreditRecoveryInput) => Promise<{ attempt: number | null }>,
) {
  const shown = useRef<Promise<{ attempt: number | null } | undefined> | null>(null);
  const show = useEffectEvent((surface: AnalyticsSurface) => send({ step: "shown", surface }));
  useEffect(() => {
    if (surface) shown.current = bestEffort("report credit recovery offer", show(surface));
  }, [surface]);
  return () => {
    void bestEffort(
      "report credit recovery click",
      shown.current?.then((result) =>
        result?.attempt ? send({ step: "clicked", attempt: result.attempt }) : undefined,
      ),
    );
  };
}

/**
 * Calls `callback` once, `ms` after mount. A new `ms` or `restartKey` starts the wait again and
 * `null` cancels it; the latest callback runs, and nothing runs after unmount.
 */
export function useTimeout(callback: () => void, ms: number | null, restartKey?: unknown): void {
  const fire = useEffectEvent(callback);
  useEffect(() => {
    if (ms === null) return;
    const timer = setTimeout(() => fire(), ms);
    return () => clearTimeout(timer);
  }, [ms, restartKey]);
}

/** `Date.now()`, refreshed every `ms` while it is not `null` and at once when it resumes. */
export function useNow(ms: number | null): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (ms === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

export interface CallClock {
  subscribe: (listener: () => void) => () => void;
  startedAt: (id: string) => number | null;
}

export function useVoiceChatDuration(group: VoiceChatGroup, clock: CallClock) {
  const snapshot = () => clock.startedAt(group.callId);
  const start = useSyncExternalStore(clock.subscribe, snapshot, snapshot);
  const now = useNow(start === null ? null : 1000);
  return start === null ? voiceChatDuration(group) : Math.max(0, Math.floor((now - start) / 1000));
}

/** Whole seconds since this component first saw the current `key`, ticking while `running`. */
export function useSecondsSince(key: unknown, running: boolean): number {
  const [since, setSince] = useState(() => ({ key, at: Date.now() }));
  if (!Object.is(since.key, key)) setSince({ key, at: Date.now() });
  const now = useNow(running ? 1000 : null);
  return Math.max(0, Math.floor((now - since.at) / 1000));
}

/** A list filtered by a search box's query, with the query state the box binds to. */
export function useListSearch<T>(items: readonly T[], options: ListSearchOptions<T>) {
  const [query, setQuery] = useState("");
  return { query, setQuery, ...listSearch(items, query, options) };
}

/** Longer than a second press takes to follow the first. */
const SETTLE_MS = 800;

/**
 * Whether the cards have just moved, from the very render that moves them: a press meant for a card
 * that left must not answer the one that took its place. `order` names the cards from the top.
 */
export function useCardsMoved(order: string): boolean {
  const [shown, setShown] = useState({ order, moved: false });
  // Cards added below the others move none of them.
  if (shown.order !== order)
    setShown({ order, moved: shown.moved || !order.startsWith(shown.order) });
  useTimeout(() => setShown({ order, moved: false }), shown.moved ? SETTLE_MS : null, order);
  return shown.moved;
}

/** Picking several waiting approvals, to answer them with one press. */
export function usePickedApprovals(cards: WaitingApproval[]) {
  /** What each picked card's digest was when it was picked, by message id. */
  const [picked, setPicked] = useState<ReadonlyMap<string, string> | null>(null);
  if (picked && !cards.length) setPicked(null);
  // A card that left is no longer picked, and neither is one that shows something else by now.
  const chosen = picked
    ? cards.filter(({ message, digest }) => picked.get(message.id) === digest)
    : [];
  return {
    picking: picked !== null,
    /** An older server gives no digest, and takes one answer at a time. */
    canPick: cards.length > 1 && cards.every(({ digest }) => digest),
    chosen,
    start: () => setPicked(new Map()),
    cancel: () => setPicked(null),
    toggle(messageId: string) {
      const card = cards.find(({ message }) => message.id === messageId);
      setPicked((now) => {
        const next = new Map(now);
        if (card && now?.get(messageId) !== card.digest) return next.set(messageId, card.digest);
        next.delete(messageId);
        return next;
      });
    },
    toggleAll() {
      const all = cards.map(({ message, digest }) => [message.id, digest] as const);
      setPicked(new Map(chosen.length < cards.length ? all : []));
    },
  };
}
