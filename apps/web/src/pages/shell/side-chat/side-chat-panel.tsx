import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import {
  isThreadSnapshotEvent,
  needsThreadSnapshotAfterEvent,
  reconcileRefreshedThread,
  reduceThreadSnapshot,
  runThreadSubscription,
} from "@rakazo/core";
import { temporaryChatTitle } from "@rakazo/i18n/temporary-chat";
import { Button, Spinner, toast } from "@rakazo/ui-web";
import { X } from "lucide-react";
import type { ComponentProps, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { ErrorNotice } from "../../../components/ErrorNotice";
import { prependThreadMessagePage } from "../../../lib/query/thread-events";
import { errorText } from "../../../lib/query/user-error";
import { Transcript } from "../chat/transcript";
import { useThreadState } from "../chat/use-thread-state";
import { useTranscriptView } from "../chat/use-transcript-view";
import { ChatComposerArea } from "../composer/chat-composer-area";
import { useComposerActions } from "../composer/use-composer-actions";
import { PanelHeader } from "../panel-header";
import { checkTemporaryChat } from "./ended-temporary-chats";
import { SideChatPrivacy } from "./temporary-chat";
import { useTemporaryChat } from "./use-temporary-chat";

export type SideChatProps = {
  sideThreadId: string;
  /** 본 대화의 줄로 연 임시 대화. 대화를 읽기 전에도, 이미 끝나 읽을 수 없어도 안다. */
  temporaryUntil?: string;
  /** 방금 열어 곧바로 쓸 대화. 입력칸으로 초점을 옮기고 나면 비운다. */
  focusInput?: RefObject<{ id?: string } | null>;
  onSaved: () => void;
  composerOptions: Parameters<typeof useComposerActions>[0];
  composerProps: ComponentProps<typeof ChatComposerArea>;
  transcriptProps: ComponentProps<typeof Transcript>;
};

export function SideChatPanel({
  bot,
  sideThreadId,
  temporaryUntil,
  focusInput,
  onSaved,
  composerOptions,
  composerProps,
  transcriptProps,
  onClose,
}: SideChatProps & { bot: Bot; onClose: () => void }) {
  const { t } = useLingui();
  const { rpc } = composerOptions;
  const thread = useThreadState(true);
  const { snapshot, snapshotRef, commitSnapshot } = thread;
  const target = { botId: bot.id, sideThreadId };
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** 읽기를 몇 번째 시작했는지. 서버가 거절해 멈추면 `stopped`가 같은 수가 된다. */
  const [attempt, setAttempt] = useState(1);
  const [stopped, setStopped] = useState(0);
  const [jump, setJump] = useState<{ messageId: string; nonce: number } | null>(null);
  const refresh = async () => {
    const next = await rpc.threads.get(target);
    commitSnapshot(reconcileRefreshedThread(snapshotRef.current, next, null, true).snapshot);
    return next;
  };
  const refreshThreadRef = useRef(refresh);
  refreshThreadRef.current = refresh;
  useEffect(() => {
    const abort = new AbortController();
    void runThreadSubscription({
      signal: abort.signal,
      loadInitial: refresh,
      loadHead: () => rpc.threads.head(target, { signal: abort.signal }),
      refresh,
      currentSnapshot: () => snapshotRef.current,
      subscribe: (cursor, signal) => rpc.threads.subscribe({ ...target, cursor }, { signal }),
      applyEvent: (event) => {
        if (isThreadSnapshotEvent(event))
          commitSnapshot(
            reduceThreadSnapshot(snapshotRef.current, event),
            event.type === "thread.progress",
          );
      },
      onEvent: (event) => {
        if (needsThreadSnapshotAfterEvent(event))
          void refresh().catch((error) =>
            toast.error(errorText(error, t`Couldn’t load the side chat.`)),
          );
      },
    })
      .catch((error) => {
        if (!abort.signal.aborted) toast.error(errorText(error, t`Couldn’t load the side chat.`));
      })
      // 서버가 이 대화를 더 주지 않는다. 끝난 임시 대화가 아니면 다시 읽을 수 있게 한다.
      .then(async () => {
        if (!abort.signal.aborted) await checkTemporaryChat(sideThreadId);
        if (!abort.signal.aborted) setStopped(attempt);
      });
    return () => abort.abort();
  }, [sideThreadId, rpc, attempt]);
  const until = snapshot?.temporaryUntil ?? temporaryUntil;
  const temporary = Boolean(until);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 이미 끝난 대화를 골랐으면 입력칸 대신 끝났다는 글로 간다.
    const start = root.current?.querySelector<HTMLElement>("textarea, p[tabindex]");
    if (!start || focusInput?.current?.id !== sideThreadId) return;
    focusInput.current = null;
    start.focus();
  });
  const view = useTranscriptView({
    snapshot,
    inGroup: false,
    groupId: undefined,
    active: bot,
    activeGroup: undefined,
    bots: composerOptions.botsRef.current,
    archivedBots: [],
    meId: transcriptProps.meId,
  });
  const composer = useComposerActions({
    ...composerOptions,
    sideThreadId,
    pointAsk: null,
    activeSnapshot: snapshot,
    refreshThreadRef,
    updateSnapshot: thread.updateSnapshot,
    clearReadBoundary: () => {},
  });
  const { ended, remove, notice } = useTemporaryChat({
    rpc,
    target,
    temporary,
    until,
    quotes: composer.replyQuotes,
    onClose,
    onDeleted: onSaved,
  });

  async function older(until?: string) {
    if (loadingOlder || snapshot?.olderCursor == null) return;
    setLoadingOlder(true);
    try {
      let before: number | null | undefined = snapshot.olderCursor;
      do {
        const page = await rpc.threads.messages({ ...target, before });
        thread.updateSnapshot((prev) => prependThreadMessagePage(prev, page));
        if (!until || page.messages.some((message) => message.id === until)) break;
        if (page.olderCursor == null || page.olderCursor >= before) return;
        before = page.olderCursor;
      } while (before != null);
    } catch (error) {
      toast.error(errorText(error, t`Couldn’t load older messages.`));
    } finally {
      setLoadingOlder(false);
    }
  }
  return (
    <div ref={root} className="flex h-full min-h-0 flex-col">
      <PanelHeader>
        <span className="text-body text-muted-foreground">
          {temporary ? temporaryChatTitle() : <Trans>Side chat</Trans>}
        </span>
        <div className="flex items-center gap-1">
          {remove}
          <Button
            variant="floating"
            size="icon-lg"
            aria-label={t`Close side chat`}
            onClick={onClose}
          >
            <X className="size-4.5" />
          </Button>
        </div>
      </PanelHeader>
      {ended}
      {snapshot && !ended ? (
        <SideChatPrivacy temporary={temporary}>
          <Transcript
            {...transcriptProps}
            {...view.transcriptProps}
            {...composer.transcriptProps}
            artifactTarget={target}
            sideChats={undefined}
            scrollRef={thread.messageScroll}
            scrollRequest={jump}
            onScrollRequestHandled={() => setJump(null)}
            markedUnreadMessageId={undefined}
            unreadAfterSeq={null}
            onMarkUnread={undefined}
            loadingOlder={loadingOlder}
            onLoadOlder={() => older()}
            onLoadNewer={undefined}
            onShowLatest={undefined}
            onReply={composer.replyToMessage}
            onQuote={composer.addQuote}
            onQuoteShortcutChange={undefined}
            onJumpToMessage={async (messageId) => {
              if (!snapshot.messages.some((message) => message.id === messageId))
                await older(messageId);
              setJump({ messageId, nonce: Date.now() });
            }}
            onRefresh={async () => {
              await refresh();
            }}
          />
          <ChatComposerArea
            {...composerProps}
            startSideChat={undefined}
            notice={notice}
            composer={{
              ...composer,
              sendMessage: async (...args) => {
                const sent = await composer.sendMessage(...args);
                if (sent && !snapshot.messages.length) onSaved();
                if (!sent) void checkTemporaryChat(sideThreadId);
                return sent;
              },
            }}
            activeSnapshot={snapshot}
            running={view.composerRunning}
            phoneCallsEnabled={false}
            voiceCall={undefined}
            modelPicker={null}
          />
        </SideChatPrivacy>
      ) : ended ? null : stopped === attempt ? (
        <ErrorNotice error={{ message: t`Couldn’t load the side chat.`, helpUrl: undefined }}>
          <Button variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}>
            <Trans>Retry</Trans>
          </Button>
        </ErrorNotice>
      ) : (
        <Spinner />
      )}
    </div>
  );
}
