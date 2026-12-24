import type { MenuAction } from "@expo/ui/community/menu";
import { ph, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { attachmentMaxBytes, attachmentMaxCount } from "@rakazo/contracts";
import { attachmentsForThread } from "@rakazo/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { registerSessionDiskCache } from "../../api/session";
import { errorText } from "../../api/user-error";
import type { ComposerDraftScope } from "../../composer/composer-draft";
import { documentScanSupported, scannerName } from "../../composer/document-scan";
import type { IncomingShare } from "../../composer/incoming-share";
import {
  finishIncomingShare,
  isIncomingShareCurrent,
  releaseIncomingShareFiles,
  retryIncomingShare,
  takeIncomingShare,
} from "../../composer/incoming-share";
import type { PickedAttachment } from "../../composer/pick-attachments";
import {
  deleteScan,
  pickDocuments,
  pickFromLibrary,
  readDroppedFiles,
  readSharedFiles,
  scanDocument,
  takePhoto,
} from "../../composer/pick-attachments";
import { attachmentCountSkipReason } from "../../composer/pick-attachments-filter";
import { useFileDrop } from "../../composer/use-file-drop";
import { subscribeAppVisible } from "../../platform/app-foreground";
import { reportMobileError } from "../../platform/monitoring";
import { useSharedDraft } from "./shared-draft";
import { sendsFromMemory, sendsPickedFile, subscribeUnsentSends } from "./thread-feedback";

export type PendingAttachment = PickedAttachment & { threadKey: string };

function retainedScopeKey(scope: ComposerDraftScope): string {
  return `${scope.apiBase}\n${scope.userId}\n${scope.threadKey}`;
}

/** A chat's unsent attachments, kept while its screen is away so leaving without sending does
 * not lose them. The files are the app's own copies, so only their paths are held here. */
const retainedDraftAttachments = new Map<string, PendingAttachment[]>();

type RetainedCopy = {
  uri: string;
  release: (uri: string) => void;
  /** Unset until the first render with the attachment has reached a draft. */
  drafted?: boolean;
  /** The share it came from, until the app would no longer lose the attachment if it ended. */
  share?: IncomingShare;
};

/** The iOS share copy an imported attachment came from, or the file of a scan, released only when
 * that attachment is sent or removed. Until then an unsent one is never without its file. */
const retainedCopies = new Map<string, RetainedCopy>();

function releaseShareCopy(uri: string) {
  releaseIncomingShareFiles([{ uri, name: "", mimeType: null }]);
}

/** The share whose text could not be saved, so only Android still has it if the app ends. */
let unsavedShare: number | undefined;

/** Lets Android forget a share once none of its files, read together or later, can be lost. */
function finishShare(share: IncomingShare) {
  if (share.generation === unsavedShare) return;
  for (const copy of retainedCopies.values())
    if (copy.share?.generation === share.generation) return;
  finishIncomingShare(share);
}

/** Releases the copies that no draft holds and no waiting message reads. */
function releaseUnusedCopies() {
  for (const [id, copy] of retainedCopies) {
    if (copy.drafted !== false) continue;
    // Still uploading is fine: a restart sends the saved message again.
    const done = sendsFromMemory(id) ? undefined : copy.share;
    if (done) {
      copy.share = undefined;
      finishShare(done);
    }
    const { uri, release, share } = copy;
    if (share || sendsPickedFile(id, uri)) continue;
    retainedCopies.delete(id);
    release(uri);
  }
}
subscribeUnsentSends(releaseUnusedCopies);

/** Every session change (sign-in, sign-out, server switch) deletes retained drafts and their
 * copies, so another account inherits none of them. */
function clearRetainedAttachments() {
  retainedDraftAttachments.clear();
  for (const copy of retainedCopies.values()) copy.drafted = false;
  releaseUnusedCopies();
}
registerSessionDiskCache(clearRetainedAttachments);

export function formatAttachmentSkip(item: { name: string; reason: string }): string {
  const name = item.name === "camera" ? t`Camera` : item.name;
  if (item.reason === "permission denied") return t`${name} (permission denied)`;
  if (item.reason.startsWith("over "))
    return t`${name} (over ${ph({ limit: item.reason.slice(5) })})`;
  if (item.reason === "unsupported type") return t`${name} (unsupported type)`;
  const maxMatch = /^max (\d+) attachments$/.exec(item.reason);
  if (maxMatch) {
    return t`${name} (max ${ph({ count: maxMatch[1] ?? "" })} attachments)`;
  }
  if (item.reason === "could not read") return t`${name} (could not read)`;
  return `${name} (${item.reason})`;
}

/** The composer's draft attachments, kept per chat, from the picker menu or a file drop. */
export function useThreadAttachments({
  botId,
  groupId,
  readOnly,
  focused,
  uploadConfig,
  draftScope,
}: {
  botId?: string;
  groupId?: string;
  readOnly: boolean;
  /** Whether the chat is the screen in front. */
  focused: boolean;
  uploadConfig?: { maxUploadSizeBytes?: number; maxAttachmentsPerMessage?: number };
  /** The chat's draft key; unsent attachments stay under it between visits to the chat. */
  draftScope?: ComposerDraftScope;
}) {
  const { t } = useLingui();
  const threadKey = groupId ?? botId;
  // The chat an attachment belongs to: its draft scope, which tells a bot's shared and private
  // chats apart, so a file picked in one never lands or sends in the other.
  const attachmentKey = draftScope?.threadKey ?? threadKey;
  // The committed chat's key, read after an await: set at commit, so a render that React
  // discards never moves it.
  const attachmentKeyRef = useRef(attachmentKey);
  useLayoutEffect(() => {
    attachmentKeyRef.current = attachmentKey;
    return () => {
      attachmentKeyRef.current = undefined;
    };
  }, [attachmentKey]);
  // One stay in front on one chat. Leaving the chat or the app ends it, coming back starts another.
  const stay = useRef<object | null>(null);
  /** The stay in which the scanner was last asked for. */
  const lastScan = useRef<object | null>(null);
  useLayoutEffect(() => {
    if (!focused) return;
    stay.current = {};
    const unsubscribe = subscribeAppVisible(() => {
      stay.current = {};
    });
    return () => {
      unsubscribe();
      stay.current = null;
    };
  }, [attachmentKey, focused]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>(() =>
    draftScope ? (retainedDraftAttachments.get(retainedScopeKey(draftScope)) ?? []) : [],
  );
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  // A notice names files picked for one chat; another chat on the same screen starts without it.
  const [noticeKey, setNoticeKey] = useState(attachmentKey);
  if (noticeKey !== attachmentKey) {
    setNoticeKey(attachmentKey);
    setAttachmentNotice(null);
  }
  const activePendingAttachments = attachmentsForThread(pendingAttachments, attachmentKey);
  // Read by a second drop that starts before the first one commits.
  const pendingAttachmentsRef = useRef(pendingAttachments);
  pendingAttachmentsRef.current = pendingAttachments;
  const importingShare = useRef(false);
  const [shareImporting, setShareImporting] = useState(false);
  // The chat whose draft this state holds; a warm link to another chat reuses the screen, so
  // the state swaps to that chat's draft instead of writing this chat's over it.
  const liveScopeKey = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const key = draftScope ? retainedScopeKey(draftScope) : null;
    if (liveScopeKey.current !== key) {
      liveScopeKey.current = key;
      if (key !== null) setPendingAttachments(retainedDraftAttachments.get(key) ?? []);
      return;
    }
    if (key !== null) {
      if (pendingAttachments.length) retainedDraftAttachments.set(key, pendingAttachments);
      else retainedDraftAttachments.delete(key);
    }
    // A copy goes only once its attachment does: sent, removed, or dropped for another chat.
    const unsent = new Set(pendingAttachments.map((item) => item.id));
    for (const list of retainedDraftAttachments.values())
      for (const item of list) unsent.add(item.id);
    for (const [id, copy] of retainedCopies) {
      if (unsent.has(id)) copy.drafted = true;
      else if (copy.drafted) copy.drafted = false;
    }
    releaseUnusedCopies();
  }, [pendingAttachments, draftScope]);

  const attachActions: MenuAction[] = [
    { id: "library", title: t`Photo library`, image: "photo.on.rectangle" },
    { id: "camera", title: t`Camera`, image: "camera" },
    ...(documentScanSupported
      ? [{ id: "scan", title: scannerName(), image: "doc.viewfinder" as const }]
      : []),
    { id: "file", title: t`File`, image: "doc" },
  ];

  function attachFrom(source: string) {
    if (importingShare.current) return;
    if (source === "library") void addAttachments(pickFromLibrary);
    else if (source === "camera") void addAttachments(takePhoto);
    else if (source === "scan") void scanPaper();
    else if (source === "file") void addAttachments(pickDocuments);
  }

  async function scanPaper() {
    const asked = stay.current;
    if (!asked || lastScan.current === asked) return;
    lastScan.current = asked;
    const first = { onDownload: setAttachmentNotice, stillWanted: () => stay.current === asked };
    const askedAgain = () => lastScan.current !== asked;
    await addAttachments((...limits) => scanDocument(...limits, first), deleteScan, askedAgain);
    if (stay.current === asked) stay.current = {};
  }

  async function addAttachments(
    picker: (
      existingCount: number,
      maxBytes: number,
      maxCount: number,
    ) => Promise<{
      attachments: PickedAttachment[];
      skipped: Array<{ name: string; reason: string }>;
    }>,
    /** Deletes a picked file that is ours, once its attachment is gone. */
    release?: (uri: string) => void,
    /** Whether a newer request took over, whose notice an older one leaves alone. */
    askedAgain = () => false,
  ) {
    const targetKey = attachmentKey;
    if (!targetKey) return;
    const stale = () => attachmentKeyRef.current !== targetKey || askedAgain();
    let result: Awaited<ReturnType<typeof picker>>;
    try {
      result = await picker(
        activePendingAttachments.length,
        attachmentMaxBytes(uploadConfig),
        attachmentMaxCount(uploadConfig),
      );
    } catch (error) {
      // A picker that fails to open reports it instead of rejecting unhandled.
      if (stale()) return;
      setAttachmentNotice(errorText(error, t`Could not attach files`));
      return;
    }
    if (stale()) {
      if (release) for (const { uri } of result.attachments) release(uri);
      return;
    }
    // Two drops can overlap, so the room left is settled against the draft as it
    // is now, not as it was when this read began.
    const room = Math.max(
      0,
      attachmentMaxCount(uploadConfig) -
        attachmentsForThread(pendingAttachmentsRef.current, targetKey).length,
    );
    const accepted = result.attachments
      .slice(0, room)
      .map((attachment) => ({ ...attachment, threadKey: targetKey }));
    if (accepted.length) {
      // The ref moves now, not only at the next render, so another read that settles
      // before that render sees the room this one has already taken.
      pendingAttachmentsRef.current = [...pendingAttachmentsRef.current, ...accepted];
      setPendingAttachments((current) => [...current, ...accepted]);
    }
    if (release) {
      for (const { id, uri } of accepted) retainedCopies.set(id, { uri, release });
      for (const { uri } of result.attachments.slice(room)) release(uri);
    }
    const skipped = [
      ...result.skipped,
      ...result.attachments.slice(room).map((attachment) => ({
        name: attachment.name,
        reason: attachmentCountSkipReason(attachmentMaxCount(uploadConfig)),
      })),
    ];
    setAttachmentNotice(
      skipped.length
        ? t`Skipped ${ph({ items: skipped.map((item) => formatAttachmentSkip(item)).join(", ") })}`
        : null,
    );
  }

  useFileDrop(
    threadKey ?? null,
    ({ files, skipped }) => {
      void addAttachments((count, maxBytes, maxCount) =>
        readDroppedFiles(files, count, maxBytes, skipped, maxCount),
      );
    },
    {
      enabled: !readOnly && Boolean(groupId ?? botId),
      maxBytes: attachmentMaxBytes(uploadConfig),
      maxFiles: attachmentMaxCount(uploadConfig),
    },
  );

  const shared = useSharedDraft(draftScope);
  return {
    ...shared,
    // Shared text is its own id, so a share that lands while a send is prepared stops that send.
    draftIds: [...activePendingAttachments.map(({ id }) => id), shared.sharedText].filter(Boolean),
    attachmentKey,
    attachmentKeyRef,
    pendingAttachments,
    pendingAttachmentsRef,
    setPendingAttachments,
    activePendingAttachments,
    attachmentNotice,
    setAttachmentNotice,
    attachActions,
    attachFrom,
    importingShare,
    shareImporting,
    setShareImporting,
  };
}

/** Takes an incoming share when the chosen chat is visible and its upload limits are known. */
export function useIncomingShareImport({
  attachments,
  focused,
  readOnly,
  threadKey,
  uploadConfig,
}: {
  attachments: ReturnType<typeof useThreadAttachments>;
  focused: boolean;
  readOnly: boolean;
  threadKey: string | undefined;
  uploadConfig?: { maxUploadSizeBytes?: number; maxAttachmentsPerMessage?: number };
}) {
  const {
    attachmentKeyRef,
    importingShare,
    pendingAttachmentsRef,
    setShareImporting,
    setPendingAttachments,
    setAttachmentNotice,
    addSharedText,
  } = attachments;
  const [retryTick, setRetryTick] = useState(0);
  // A warm link to another chat commits before this effect's cleanup runs; a read that settles
  // in between must not land in the state the new chat is about to replace. Set at commit, so a
  // render of another chat that React discards leaves the committed chat's read in place.
  const committedThread = useRef(threadKey);
  useLayoutEffect(() => {
    committedThread.current = threadKey;
  }, [threadKey]);
  useEffect(() => {
    if (!focused || !threadKey || readOnly || !uploadConfig || importingShare.current) return;
    const share = takeIncomingShare(threadKey);
    if (!share) return;
    const targetKey = attachmentKeyRef.current;
    let active = true;
    importingShare.current = true;
    setShareImporting(true);
    void (async () => {
      try {
        const result = await readSharedFiles(
          share.files,
          attachments.activePendingAttachments.length,
          attachmentMaxBytes(uploadConfig),
          attachmentMaxCount(uploadConfig),
        );
        if (
          !active ||
          committedThread.current !== threadKey ||
          attachmentKeyRef.current !== targetKey ||
          !isIncomingShareCurrent(share)
        ) {
          retryIncomingShare(share);
          return;
        }
        if (result.failedFiles.length) {
          reportMobileError(new Error("Shared files could not be read"), "mobile.share", {
            action: "import",
          });
          retryIncomingShare({ ...share, text: "", files: result.failedFiles });
        }
        // A drop or a picker opened before the import can add files while it reads, so the
        // room left is settled against the draft as it is now, as in addAttachments.
        const maxCount = attachmentMaxCount(uploadConfig);
        const room = Math.max(
          0,
          maxCount - attachmentsForThread(pendingAttachmentsRef.current, targetKey).length,
        );
        const accepted = result.attachments
          .slice(0, room)
          .map((attachment) => ({ ...attachment, threadKey: targetKey ?? threadKey }));
        if (accepted.length) {
          pendingAttachmentsRef.current = [...pendingAttachmentsRef.current, ...accepted];
          setPendingAttachments((current) => [...current, ...accepted]);
        }
        const skipped = [
          ...result.skipped,
          ...result.attachments.slice(room).map((attachment) => ({
            name: attachment.name,
            reason: attachmentCountSkipReason(maxCount),
          })),
        ];
        setAttachmentNotice(
          skipped.length
            ? t`Skipped ${ph({ items: skipped.map((item) => formatAttachmentSkip(item)).join(", ") })}`
            : null,
        );
        if (share.text && !addSharedText(share.text)) unsavedShare = share.generation;
        // A file that became an attachment keeps its share copy until that attachment is sent
        // or removed; the rest are done (a retried one stays with its share).
        const sources = result.sources.slice(0, accepted.length);
        sources.forEach((uri, index) => {
          const id = accepted[index]?.id;
          if (id) retainedCopies.set(id, { uri, release: releaseShareCopy, share });
        });
        // Text is saved with the draft, but unsent files are gone with the app. When nothing of it
        // could be read, Android keeps it all.
        if (share.text || !result.failedFiles.length) finishShare(share);
        // A copy an unsent attachment still owns stays, even when this share left its file out:
        // the share extension reuses a file's name for its copy.
        const owned = new Set([...retainedCopies.values()].map(({ uri }) => uri));
        releaseIncomingShareFiles(share.files.filter((file) => !owned.has(file.uri)));
      } finally {
        importingShare.current = false;
        setShareImporting(false);
        // Only a pass that settings cancelled is tried again; a file the reader
        // rejected is reported once instead of looping until the share expires.
        if (!active && isIncomingShareCurrent(share)) {
          retryIncomingShare(share);
          setRetryTick((tick) => tick + 1);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [focused, threadKey, readOnly, uploadConfig, retryTick]);
}
