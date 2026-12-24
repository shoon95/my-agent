import { t } from "@lingui/core/macro";
import type { AgentSkillCatalogEntry, RpcPath } from "@rakazo/contracts";
import { withSharedText } from "@rakazo/contracts";
import type { ComposerMention, resolveComposerSendPlan } from "@rakazo/core";
import {
  abortableDelay,
  errorStatus,
  isImageInputConfirmation,
  isModelRequiredSendError,
  isServerUnreachable,
  retryDelayMs,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RpcOptions, rpc } from "../../api/api";
import type { ArtifactUploadTarget } from "../../artifacts/artifact-upload";
import type { PickedAttachment } from "../../composer/pick-attachments";
import { endedChatText, endSideChat, isMissingSideChat } from "../side-chat-end";
import { noteSideChat, sideChatKind } from "../side-chat-kind";

export type ComposerSnapshot = {
  promptText: string;
  mentions: ComposerMention[];
  skills: AgentSkillCatalogEntry[];
  replyTargetId?: string;
  replyQuotes: ReplyQuoteInput[];
  attachmentIds: string[];
};

/** A picked passage as a send carries it. */
export type ReplyQuoteInput = { messageId: string; text: string; comment?: string };

export function settleComposer(submitted: ComposerSnapshot, current: ComposerSnapshot) {
  return {
    clearComposer: JSON.stringify(current) === JSON.stringify(submitted),
  };
}

export type SendPayload = {
  originThreadKey: string;
  displayText: string;
  /** Text shared from another app; `displayText` and `plan` hold only what the person wrote. */
  sharedText?: string;
  replyPreview: string | null;
  sideThreadId?: string;
  initialBotTarget?: string;
  botTarget?: string;
  groupTarget?: string;
  reroutedToGroup: boolean;
  plan: ReturnType<typeof resolveComposerSendPlan>;
  attachments: PickedAttachment[];
  replyTargetId?: string;
  helperReply?: true;
  /** Only in sends saved by an earlier release, which quoted one passage. */
  replyQuote?: string | null;
  replyQuotes?: ReplyQuoteInput[];
  /** A reply to a page's card, sent from the page: it quotes nothing. */
  fromPage?: true;
  /** The chat on screen: a bot that has since switched between shared and private chats refuses it. */
  expectedThreadId?: string;
};

export type SendAttempt = {
  payload: SendPayload;
  clientNonce: string;
  artifactIds: Map<string, string>;
  state: "queued" | "pending" | "failed" | "refused";
  acceptedSeq?: number;
  /** The run the accepted send started, shown as queued until the thread reports it. */
  acceptedRun?: { runId: string; taskId: string };
  apiBase: string;
  spaceId: string | null;
  userId: string;
  cacheSession: string;
  /** The signed-in session the attempt began in; a failure after sign-out is dropped. */
  session: number;
  error?: string;
  retry?: number;
  imageConfirmation?: boolean;
  imageHandling?: "file";
};

type SeedUploadedImagePreview = (
  target: { botId: string } | { groupId: string },
  artifactId: string,
  mimeType: string,
  source: {
    previewUri: string;
    size?: { width: number; height: number };
    expectedScope?: {
      apiBase: string;
      userId: string;
      cacheSession: string;
    };
  },
) => Promise<void>;

type UploadAttachment = (
  target: ArtifactUploadTarget,
  attachment: PickedAttachment,
  clientNonce: string,
) => Promise<{ id: string }>;

export async function deliverSend(
  payload: SendPayload,
  attempt: SendAttempt,
  request: typeof rpc,
  upload: UploadAttachment,
  foregroundDevice?: Config["foregroundDevice"],
  seedImagePreview?: SeedUploadedImagePreview,
): Promise<number | undefined> {
  const { plan, groupTarget, botTarget, reroutedToGroup, attachments } = payload;
  const target = groupTarget
    ? { groupId: groupTarget }
    : { botId: botTarget!, expectedThreadId: payload.expectedThreadId };
  if (!plan.shouldSend) {
    if (plan.shouldRunRoutines)
      await request("threads/sendWithRoutines", {
        ...target,
        clientNonce: attempt.clientNonce,
        routineIds: plan.routineIds,
      });
    return undefined;
  }
  const artifactTarget = groupTarget ? { groupId: groupTarget } : { botId: botTarget! };
  const artifactIds: string[] = [];
  for (const [index, pending] of attachments.entries()) {
    let id = attempt.artifactIds.get(pending.id);
    if (!id) {
      ({ id } = await upload(target, pending, `${attempt.clientNonce}:${index}`));
      attempt.artifactIds.set(pending.id, id);
    }
    if (seedImagePreview && pending.previewUri) {
      void bestEffort(
        "seed uploaded image preview",
        seedImagePreview(artifactTarget, id, pending.mimeType, {
          previewUri: pending.previewUri,
          size:
            pending.width && pending.height
              ? { width: pending.width, height: pending.height }
              : undefined,
          expectedScope: {
            apiBase: attempt.apiBase,
            userId: attempt.userId,
            cacheSession: attempt.cacheSession,
          },
        }),
      );
    }
    artifactIds.push(id);
  }
  const { text, sharedFrom } = withSharedText(plan.trimmed, payload.sharedText);
  const message = {
    ...target,
    ...(payload.sideThreadId && { sideThreadId: payload.sideThreadId }),
    clientNonce: attempt.clientNonce,
    imageHandling: attempt.imageHandling ?? "confirm",
    text: text || undefined,
    sharedFrom,
    mentions: plan.mentionPayload.length ? plan.mentionPayload : undefined,
    artifactIds: artifactIds.length ? artifactIds : undefined,
    helperReply: reroutedToGroup ? undefined : payload.helperReply,
    replyToMessageId: reroutedToGroup ? undefined : payload.replyTargetId,
    replyQuote: reroutedToGroup ? undefined : (payload.replyQuote ?? undefined),
    replyQuotes: reroutedToGroup ? undefined : payload.replyQuotes,
    fromPage: reroutedToGroup ? undefined : payload.fromPage,
    ...(groupTarget ? undefined : foregroundDevice?.()),
  } as const;
  // The routines run in the same server operation as the message: both or neither.
  const sent = plan.shouldRunRoutines
    ? (await request("threads/sendWithRoutines", { ...message, routineIds: plan.routineIds })).send
    : undefined;
  // Runs already saved for this nonce return no message; the plain send saves or replays it.
  const accepted = sent ?? (await request("threads/send", message));
  attempt.acceptedRun = { runId: accepted.runId, taskId: accepted.taskId };
  return accepted.seq;
}

export type OutboxScope = Pick<SendAttempt, "apiBase" | "spaceId" | "userId" | "cacheSession">;
export type UnsentDisk = {
  /** Copies the attachments' files and points the attempt at the copies; false when full. */
  admit(attempt: SendAttempt): boolean;
  forget(attempt: SendAttempt): void;
  save(attempts: SendAttempt[]): void;
  load(session: number, scope: OutboxScope): SendAttempt[];
  clear(): void;
};
type Config = {
  request(
    proc: RpcPath,
    body: unknown,
    options: RpcOptions | undefined,
    spaceId: string | null,
  ): Promise<unknown>;
  upload(
    ...args: [...Parameters<UploadAttachment>, spaceId: string | null]
  ): ReturnType<UploadAttachment>;
  scope(): OutboxScope | null;
  foregroundDevice?(): { nativeCalendarDeviceKey: string; nativeDeviceApps?: string[] } | undefined;
  seedImagePreview?: SeedUploadedImagePreview;
  serverReachable(): boolean;
  /** True while a password change may have revoked the session before replacing it. */
  passwordChanging(): boolean;
  disk: UnsentDisk;
  errorText(error: unknown): string;
  /** `lostText`: 대화가 끝났고 그 화면도 없어, 이 글을 돌려줄 다른 자리가 없다. */
  notDelivered(attempt: SendAttempt, lostText?: string): void;
};
let config: Config | undefined;
let unsentSends: SendAttempt[] = [];
let sessionCount = 0;
let restored = false;
let diskReadable = true;
const memoryOnly = new WeakSet<SendAttempt>();
/** Attachments on disk of memory-only sends; the next save lists them again. */
const writtenFiles = new WeakMap<SendAttempt, PickedAttachment[]>();
/** Memory-only sends that may have files no index lists: a failed admission or deletion left them. */
const unlistedFiles = new WeakSet<SendAttempt>();
/** True when the next index save lists the send: it was never memory-only, or its files are written. */
function isListed(attempt: SendAttempt) {
  return !memoryOnly.has(attempt) || writtenFiles.has(attempt);
}
/** 임시 대화이거나 아직 모르는 곁가지의 글은 보낼 때까지 메모리에만 둔다. */
function staysInMemory({ sideThreadId }: SendPayload) {
  return sideThreadId !== undefined && sideChatKind(sideThreadId) !== "ordinary";
}
/**
 * 이 글을 받을 곁가지가 끝났으면 그 id. 보내기의 404는 연결이 끊긴 커넥터를 부른 글에도 오므로,
 * 대화가 정말 없는지 따로 묻는다.
 */
async function endedSideChat({ payload, spaceId }: SendAttempt, error: unknown) {
  const { botTarget: botId, sideThreadId } = payload;
  if (!isMissingSideChat(sideThreadId, error)) return undefined;
  return config!.request("threads/head", { botId, sideThreadId }, undefined, spaceId).then(
    () => undefined,
    (reason) => (isMissingSideChat(sideThreadId, reason) ? sideThreadId : undefined),
  );
}
/**
 * 끝난 대화의 글을 화면이 없으면 창으로 돌려준다. 화면이 있으면 끝난 화면이 돌려준다. 안드로이드는
 * 새 창이 앞 창을 닫으므로, 보내기가 멈춘 뒤 한 번에 모은다.
 */
function returnLostSends(ended: Set<string>) {
  const lost = waiting().filter(
    ({ payload }) => ended.has(payload.sideThreadId ?? "") && !screens.has(payload.originThreadKey),
  );
  if (!lost[0]) return;
  for (const attempt of lost) remove(attempt);
  const texts = lost.map((attempt) => attempt.payload.displayText);
  config!.notDelivered(lost[0], texts.join("\n\n"));
}
let running: Promise<void> | undefined;
let rateLimitWait: { controller: AbortController; force: boolean } | undefined;

function pauseForRateLimit(error: unknown) {
  const wait = { controller: new AbortController(), force: pendingForce === true };
  rateLimitWait = wait;
  pendingForce = null;
  void bestEffort(
    "resume rate-limited outbox",
    abortableDelay(retryDelayMs(error, 1_000), wait.controller.signal).then(() => {
      if (rateLimitWait !== wait) return;
      rateLimitWait = undefined;
      return sendWaitingMessages(wait.force);
    }),
  );
}

/** A retry that arrived while a drain was in progress, run once that drain stops. */
let pendingForce: boolean | null = null;
const watchers = new Set<() => void>();
const deliveredListeners = new Set<(attempt: SendAttempt) => void>();
const echoes = new Map<string, Set<number>>();
const screens = new Map<string, number>();
/** Removed sends whose files wait for a saved index that no longer lists them. */
const removed = new Set<SendAttempt>();
export const OUTBOX_MAX_ENTRIES = 20;

export function subscribeUnsentSends(watcher: () => void) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}
function getUnsentSends() {
  return unsentSends;
}
function waiting() {
  return unsentSends.filter((a) => a.acceptedSeq === undefined);
}
/**
 * Whether an unsent message may still read an attachment's picked file: until the queue's own copy
 * replaces it, and until a delivery that began before that ends.
 */
export function sendsPickedFile(id: string, uri: string) {
  return waiting().some(({ state, payload }) =>
    payload.attachments.some((item) => item.id === id && (item.uri === uri || state === "pending")),
  );
}
/** Whether an unsent message with this attachment would be lost with the app. */
export function sendsFromMemory(id: string) {
  return waiting().some(
    (attempt) =>
      memoryOnly.has(attempt) && attempt.payload.attachments.some((item) => item.id === id),
  );
}
/** A clear that failed: discarded messages may still be on disk, so nothing is saved next to them. */
let clearPending = false;
function tryDisk<T>(operation: () => T, fallback: T): T {
  try {
    return operation();
  } catch (error) {
    console.warn("Outbox storage unavailable", error);
    return fallback;
  }
}
function finishPendingClear() {
  if (clearPending) {
    clearPending = !tryDisk(() => {
      config!.disk.clear();
      return true;
    }, false);
  }
  return !clearPending;
}
/** Admits a copy: the live send keeps the picked files until the index lists the written ones. */
function admitCopy(attempt: SendAttempt) {
  const copy = { ...attempt, payload: { ...attempt.payload } };
  return config!.disk.admit(copy) ? copy.payload.attachments : undefined;
}

/** Admits a memory-only send again, first deleting files no index lists if they block it. */
function admitAgain(attempt: SendAttempt, attempts: SendAttempt[]) {
  const written = admitCopy(attempt);
  if (written || !unlistedFiles.has(attempt)) return written;
  // The folder belongs to another send with this nonce whose files are listed or written.
  const owned = [...attempts, ...unsentSends].some(
    (other) => other !== attempt && other.clientNonce === attempt.clientNonce && isListed(other),
  );
  if (owned) return undefined;
  config!.disk.forget(attempt);
  return admitCopy(attempt);
}

/** Saves the index, then deletes files only once it no longer lists them. */
function save(attempts: SendAttempt[]) {
  return tryDisk(() => {
    if (!finishPendingClear() || !diskReadable) return false;
    // A write error left these in memory only. Ones whose files were written join this index
    // directly; the others admit again, and a successful admission is recorded at once, so a
    // later save lists it rather than re-admitting over its own files. What still cannot reach
    // disk waits for a later save without blocking the others.
    for (const attempt of attempts) {
      if (isListed(attempt) || staysInMemory(attempt.payload)) continue;
      const answered = tryDisk(() => {
        const written = admitAgain(attempt, attempts);
        if (written) {
          writtenFiles.set(attempt, written);
          unlistedFiles.delete(attempt);
        }
        return true;
      }, false);
      if (!answered) unlistedFiles.add(attempt);
    }
    const listed = attempts.filter(isListed);
    config!.disk.save(listed);
    // Only now does the index on disk list them, so the written files are theirs to use.
    for (const attempt of listed) {
      if (!memoryOnly.has(attempt)) continue;
      attempt.payload.attachments = writtenFiles.get(attempt)!;
      memoryOnly.delete(attempt);
      writtenFiles.delete(attempt);
      removed.delete(attempt);
    }
    for (const attempt of removed) {
      removed.delete(attempt);
      if (listed.some((a) => a.clientNonce === attempt.clientNonce)) continue;
      config!.disk.forget(attempt);
      // Sent again, it uses the picked files until a new admission and index save succeed.
      writtenFiles.delete(attempt);
      unlistedFiles.add(attempt);
    }
    return true;
  }, false);
}
function changed() {
  unsentSends = [...unsentSends];
  if (restored && config) save(waiting());
  for (const watcher of watchers) watcher();
}
function inScope(attempt: SendAttempt) {
  const scope = config?.scope();
  return (
    !!scope &&
    attempt.session === sessionCount &&
    attempt.apiBase === scope.apiBase &&
    attempt.userId === scope.userId &&
    attempt.cacheSession === scope.cacheSession
  );
}
/**
 * A send that settled after the session changed. An account change already dropped it; after a
 * password change it waits, saved, for the drain under the new session.
 */
function requeue(attempt: SendAttempt) {
  if (!unsentSends.includes(attempt)) return;
  attempt.state = "queued";
  changed();
}
function remove(attempt: SendAttempt) {
  unsentSends = unsentSends.filter((a) => a !== attempt);
  // A saved index may still list the message, so its files go only after the index drops it.
  removed.add(attempt);
  changed();
}
/** 보통 곁가지로 확인됐으니, 메모리에만 두었던 글을 적는다. */
export function saveUnsentSends() {
  if (unsentSends.some((attempt) => !isListed(attempt))) changed();
}
export function configureUnsentSends(next: Config) {
  config = next;
}
export function restoreUnsentSends() {
  const scope = config?.scope();
  if (restored || !scope || !config) return;
  // Restore before the first write; repeated preparation cannot duplicate nonces.
  // Leave unread messages intact until a later launch can restore them.
  diskReadable = false;
  unsentSends =
    tryDisk(() => {
      const loaded = config!.disk.load(sessionCount, scope);
      diskReadable = true;
      return loaded;
    }, undefined) ?? [];
  for (const attempt of unsentSends) {
    // 임시 대화의 글은 폰에 적지 않으므로, 적혀 있던 것은 보통 곁가지의 글이다.
    if (attempt.payload.sideThreadId) noteSideChat({ id: attempt.payload.sideThreadId });
    if (attempt.state === "refused" && isModelRequiredSendError(attempt.error))
      attempt.state = "failed";
  }
  restored = true;
  changed();
}
export function clearUnsentSends() {
  sessionCount += 1;
  restored = false;
  unsentSends = [];
  removed.clear();
  echoes.clear();
  pendingForce = null;
  rateLimitWait?.controller.abort();
  rateLimitWait = undefined;
  diskReadable = true;
  clearPending = !tryDisk(() => {
    config?.disk.clear();
    return true;
  }, false);
  // Never reload discarded messages while their deletion is pending.
  if (clearPending) restored = true;
  changed();
}
/** Messages still waiting to be delivered; an accepted one only waits for its echo. */
export function hasUnsentSends() {
  return waiting().length > 0;
}
export function isMemoryOnlySend(attempt: SendAttempt) {
  return memoryOnly.has(attempt);
}
/** False after a restore could not read the saved queue: an empty list then proves nothing. */
export function unsentSendsReadable() {
  return diskReadable;
}
// Alias kept for existing sign-out callers.
export const clearFailedSends = clearUnsentSends;
export function confirmEchoes(threadKey: string, seqs: Iterable<number>) {
  const seen = new Set(seqs);
  echoes.set(threadKey, seen);
  for (const attempt of unsentSends) {
    if (
      attempt.payload.originThreadKey === threadKey &&
      attempt.acceptedSeq !== undefined &&
      seen.has(attempt.acceptedSeq)
    )
      remove(attempt);
  }
}
export function subscribeDelivered(listener: (attempt: SendAttempt) => void) {
  deliveredListeners.add(listener);
  return () => {
    deliveredListeners.delete(listener);
  };
}
export function sendWaitingMessages(force = false): Promise<void> {
  if (rateLimitWait) {
    rateLimitWait.force ||= force;
    return Promise.resolve();
  }
  if (running) {
    pendingForce = pendingForce === true || force;
    return running;
  }
  const task = (async () => {
    let nextForce = force;
    const ended = new Set<string>();
    for (;;) {
      let allowUnreachable = nextForce;
      while (config && (allowUnreachable || config.serverReachable())) {
        allowUnreachable = false;
        const attempt = unsentSends.find((a) => a.state === "queued" && inScope(a));
        if (!attempt) break;
        attempt.state = "pending";
        changed();
        // A result from before a session change is stale even once the new scope is ready.
        const dispatched = config.scope();
        const stale = () => !inScope(attempt) || config?.scope() !== dispatched;
        try {
          const request = ((proc: RpcPath, body?: unknown, options?: RpcOptions) => {
            if (!inScope(attempt)) throw new Error("Session changed");
            return config!.request(proc, body, options, attempt.spaceId);
          }) as typeof rpc;
          const upload: UploadAttachment = async (...args) => {
            if (!inScope(attempt)) throw new Error("Session changed");
            return config!.upload(...args, attempt.spaceId);
          };
          const seq = await deliverSend(
            attempt.payload,
            attempt,
            request,
            upload,
            config.foregroundDevice,
            config.seedImagePreview,
          );
          // The retry under the new session gets the same seq back for the same nonce.
          if (stale()) {
            requeue(attempt);
            continue;
          }
          attempt.acceptedSeq = seq;
          for (const listener of deliveredListeners) listener(attempt);
          if (
            !screens.has(attempt.payload.originThreadKey) ||
            seq === undefined ||
            attempt.payload.reroutedToGroup ||
            echoes.get(attempt.payload.originThreadKey)?.has(seq)
          )
            remove(attempt);
          else changed();
        } catch (error) {
          const endedChat = stale() ? undefined : await endedSideChat(attempt, error);
          if (stale()) {
            requeue(attempt);
            continue;
          }
          const status = errorStatus(error);
          const responseError =
            status === undefined && error && typeof error === "object" && "cause" in error
              ? error.cause
              : error;
          const sendStatus = errorStatus(responseError);
          if (sendStatus === 429) pauseForRateLimit(responseError);
          // A password change revokes the token before its replacement arrives; the send waits
          // for the new session. Any other 401 is refused as usual.
          const unreachable = isServerUnreachable(error);
          const waitingForRetry =
            sendStatus === 429 || (sendStatus === 401 && config.passwordChanging());
          attempt.state =
            waitingForRetry || unreachable
              ? "queued"
              : !isModelRequiredSendError(error) &&
                  status &&
                  status >= 400 &&
                  status < 500 &&
                  // A 409 or 426 clears once teaching stops or the app updates, so it stays retryable.
                  ![408, 409, 425, 426, 429].includes(status)
                ? "refused"
                : "failed";
          attempt.imageConfirmation = isImageInputConfirmation(error);
          attempt.error = config.errorText(error);
          // 줄을 선 글도 함께 거절해야 보낸 차례대로 한 번에 돌려준다.
          for (const each of endedChat ? waiting() : []) {
            if (each.payload.sideThreadId === endedChat)
              Object.assign(each, { state: "refused", error: endedChatText() });
          }
          changed();
          if (attempt.state === "queued") break;
          if (endedChat) {
            ended.add(endedChat);
            endSideChat(endedChat, "elsewhere", screens.has(attempt.payload.originThreadKey));
          } else if (!attempt.retry) config.notDelivered(attempt);
        }
      }
      if (pendingForce === null) return returnLostSends(ended);
      nextForce = pendingForce;
      pendingForce = null;
    }
  })().finally(() => {
    if (running !== task) return;
    running = undefined;
    if (pendingForce === null) return;
    const next = pendingForce;
    pendingForce = null;
    void sendWaitingMessages(next);
  });
  running = task;
  return task;
}
/** `echoed` holds the seqs of the chat's user messages on screen; an echoed send hides in that render. */
export function useThreadFeedback(
  threadKey: string | undefined,
  newNonce: () => string,
  echoed?: ReadonlySet<number>,
) {
  const [errorState, setErrorState] = useState<{ text: string; fetch: boolean } | null>(null);
  const allSends = useSyncExternalStore(subscribeUnsentSends, getUnsentSends, getUnsentSends);
  const activeThread = useRef(threadKey);
  activeThread.current = threadKey;
  useEffect(() => setErrorState(null), [threadKey]);
  useEffect(() => {
    if (!threadKey) return;
    screens.set(threadKey, (screens.get(threadKey) ?? 0) + 1);
    return () => {
      const remaining = (screens.get(threadKey) ?? 1) - 1;
      if (remaining) {
        screens.set(threadKey, remaining);
        return;
      }
      screens.delete(threadKey);
      echoes.delete(threadKey);
      for (const attempt of unsentSends) {
        if (attempt.payload.originThreadKey === threadKey && attempt.acceptedSeq !== undefined)
          remove(attempt);
      }
    };
  }, [threadKey]);
  useEffect(() => {
    if (threadKey && echoed) confirmEchoes(threadKey, echoed);
  }, [threadKey, echoed]);
  return {
    error: errorState?.text ?? null,
    errorFromFetch: errorState?.fetch ?? false,
    setError(value: string | null, options?: { fetch?: boolean }) {
      if (threadKey === activeThread.current) {
        setErrorState(value ? { text: value, fetch: Boolean(options?.fetch) } : null);
      }
    },
    refreshed(key = threadKey) {
      if (key === activeThread.current) setErrorState(null);
    },
    unsentSends: allSends.filter(
      (a) =>
        a.payload.originThreadKey === threadKey &&
        inScope(a) &&
        !(a.acceptedSeq !== undefined && echoed?.has(a.acceptedSeq)),
    ),
    /** `spaceId` is the chat's own Space when it may not be the open one. */
    sendAttempt(payload: SendPayload, spaceId?: string): SendAttempt {
      const scope = config?.scope();
      // Saving before the restore would replace the queue still on disk.
      if (!scope || !restored) throw new Error("SESSION_CHANGED");
      if (waiting().length >= OUTBOX_MAX_ENTRIES) throw new Error(t`Too many unsent messages`);
      // Files left by a removal whose save failed still count against the disk budget.
      if (removed.size) save(waiting());
      const attempt: SendAttempt = {
        payload: { ...payload },
        clientNonce: newNonce(),
        artifactIds: new Map(),
        state: "queued",
        session: sessionCount,
        ...scope,
        ...(spaceId && { spaceId }),
      };
      const canPersist = !staysInMemory(payload) && finishPendingClear() && diskReadable;
      const admitted = canPersist
        ? tryDisk(() => config!.disk.admit(attempt), undefined)
        : undefined;
      if (admitted === false) throw new Error(t`Too many unsent messages`);
      // Save before the caller clears the composer whenever storage is available.
      if (admitted === undefined || !save([...waiting(), attempt])) {
        // A failed move may have committed; forget files only after a later index omits them.
        removed.add(attempt);
        memoryOnly.add(attempt);
        if (admitted === true) writtenFiles.set(attempt, attempt.payload.attachments);
        else unlistedFiles.add(attempt);
        // Until an index lists the written files, a cleanup may delete them: use the picked ones.
        attempt.payload.attachments = payload.attachments;
      }
      return attempt;
    },
    async send(attempt: SendAttempt, force = false) {
      if (!inScope(attempt) || attempt.state === "pending" || attempt.state === "refused")
        return false;
      if (!unsentSends.includes(attempt)) unsentSends.push(attempt);
      else if (force) {
        attempt.retry = (attempt.retry ?? 0) + 1;
      }
      attempt.state = "queued";
      changed();
      await sendWaitingMessages(force);
      return inScope(attempt) && attempt.acceptedSeq !== undefined;
    },
    /** 이미 빠진 글이면 `false`다. */
    discard(attempt: SendAttempt) {
      const listed = unsentSends.includes(attempt);
      if (attempt.state !== "pending") remove(attempt);
      return listed;
    },
  };
}
