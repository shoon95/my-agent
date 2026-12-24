import { t } from "@lingui/core/macro";
import {
  attachmentMaxBytes,
  attachmentMaxCount,
  messageTextFits,
  THREAD_MESSAGE_TEXT_MAX_LENGTH,
  withSharedText,
} from "@rakazo/contracts";
import { newClientId, resolveComposerSendPlan } from "@rakazo/core";
import { useRef, useState } from "react";
import { errorText } from "../../api/user-error";
import type { IncomingShare } from "../../composer/incoming-share";
import {
  chooseIncomingShareThread,
  finishIncomingShare,
  hasIncomingShare,
  incomingShareReplaced,
  releaseIncomingShareFiles,
  retryIncomingShare,
  takeIncomingShare,
} from "../../composer/incoming-share";
import { readSharedFiles } from "../../composer/pick-attachments";
import { dateLocaleForUi } from "../../i18n/i18n";
import { formatAttachmentSkip } from "./thread-attachments";
import {
  isMemoryOnlySend,
  subscribeDelivered,
  subscribeUnsentSends,
  useThreadFeedback,
} from "./thread-feedback";
import { prepareUnsentSends } from "./unsent-sends";

type ShareTarget = { id: string; name: string; spaceId: string; threadId?: string };

/**
 * Sends what another app shared straight to a bot, without its chat's composer. The share is taken
 * before anything is awaited, so a second press finds nothing to send, and the message is in the
 * outbox before it goes out, so a restart sends that one again.
 */
export function useShareSend({
  limits,
  onSent,
  onFailed,
}: {
  limits: { maxUploadSizeBytes?: number; maxAttachmentsPerMessage?: number } | undefined;
  onSent: (bot: ShareTarget) => void;
  onFailed: (reason: string) => void;
}) {
  const feedback = useThreadFeedback(undefined, newClientId);
  /** The taken share, still on screen while its files are read. */
  const [sending, setSending] = useState<IncomingShare | null>(null);
  const wanted = useRef<IncomingShare | null>(null);

  /** Puts the share in the outbox, or says why it cannot go. */
  async function queue(share: IncomingShare, bot: ShareTarget, note: string) {
    await prepareUnsentSends();
    const { attachments, skipped } = await readSharedFiles(
      share.files,
      0,
      attachmentMaxBytes(limits),
      attachmentMaxCount(limits),
    );
    if (wanted.current !== share) return "";
    if (incomingShareReplaced(share))
      for (const { name } of share.files) skipped.push({ name, reason: "could not read" });
    if (skipped.length) return skipped.map(formatAttachmentSkip).join("\n");
    const plan = resolveComposerSendPlan({ text: note, mentions: [], hasAttachments: true });
    if (!messageTextFits(withSharedText(plan.trimmed, share.text).text)) {
      const limit = new Intl.NumberFormat(dateLocaleForUi()).format(THREAD_MESSAGE_TEXT_MAX_LENGTH);
      return t`Messages can be up to ${limit} characters.`;
    }
    const attempt = feedback.sendAttempt(
      {
        originThreadKey: bot.id,
        displayText: plan.trimmed,
        ...(share.text ? { sharedText: share.text } : {}),
        replyPreview: null,
        initialBotTarget: bot.id,
        botTarget: bot.id,
        reroutedToGroup: false,
        plan,
        attachments,
        // The chat shown here: one made shared before this goes out must not take it.
        expectedThreadId: bot.threadId,
      },
      bot.spaceId,
    );
    void feedback.send(attempt);
    // A message the disk refused is lost with the app, so until it is delivered or saved after all,
    // Android keeps the share.
    if (isMemoryOnlySend(attempt)) {
      const finish = () => {
        for (const stop of stops) stop();
        finishIncomingShare(share);
      };
      const stops = [
        subscribeDelivered((delivered) => {
          if (delivered === attempt) finish();
        }),
        subscribeUnsentSends(() => {
          if (!isMemoryOnlySend(attempt)) finish();
        }),
      ];
    } else finishIncomingShare(share);
    releaseIncomingShareFiles(share.files);
    return undefined;
  }

  return {
    sending,
    async send(bot: ShareTarget, note: string) {
      chooseIncomingShareThread(bot.id);
      const share = takeIncomingShare(bot.id);
      if (!share) return;
      wanted.current = share;
      setSending(share);
      const failure = await queue(share, bot, note).catch((error) => errorText(error));
      if (failure !== undefined) {
        retryIncomingShare(share);
        // Closed meanwhile: a newer share may be on screen, or on its way.
        if (wanted.current !== share) return;
        setSending(null);
        onFailed(failure);
        // A share that arrived meanwhile still waits here for its own choice.
      } else if (hasIncomingShare()) setSending(null);
      else onSent(bot);
    },
    /** Closing the screen drops a share whose files are still being read. */
    stop() {
      wanted.current = null;
      setSending(null);
    },
  };
}
