import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, ChatAlert, PendingApproval, RunActivityRow } from "@rakazo/contracts";
import { isDurableMessage } from "@rakazo/core";
import { temporaryChatEnds, temporaryChatTitle } from "@rakazo/i18n/temporary-chat";
import { Button, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import type { NavigateFunction } from "react-router-dom";
import { spaceQueries } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { errorText } from "../../../lib/query/user-error";
import { approvalPath } from "../approvals/approval-target";
import type { useTranscriptView } from "../chat/use-transcript-view";
import { rightPanelStorageKey } from "../right-panel-state";
import type { RightPanel } from "../use-right-panel";
import { chatAlertRoute } from "../use-shell-navigation";
import { useTemporaryChatStart } from "./use-temporary-chat-start";

type SideChatSelection = {
  threadId: string;
  sideThreadId: string;
  temporaryUntil?: string;
};

export function useSideChats(
  rpc: ReturnType<typeof createSpaceRpc>,
  userId: string | undefined,
  view: ReturnType<typeof useTranscriptView>,
  { setPanel, openPanelInChat }: RightPanel,
  bots: Bot[],
  spaceId: string | null,
  navigate: NavigateFunction,
) {
  const { t, i18n } = useLingui();
  // 그룹에는 봇이 없고, 아직 읽지 못한 대화에는 둘 다 없다.
  const threadId = view.activeSnapshot?.threadId;
  const botId = (!view.activeSnapshot?.groupId && view.activeSnapshot?.botId) || undefined;
  const messageId = view.transcript.messages.findLast(isDurableMessage)?.id;
  const [selection, select] = useState<SideChatSelection>();
  const queries = spaceQueries(userId ?? null, spaceId);
  const { data: receipts, refetch } = useQuery({
    // `sideChats` 소식이 갱신하는 이름. 같은 봇이라도 본 대화가 바뀌면 다른 목록이다.
    queryKey: [
      ...queries.threads.sideChats.queryKey({
        input: { botId: botId!, temporary: true },
      }),
      threadId,
    ],
    enabled: Boolean(botId && threadId),
    queryFn: () => rpc.threads.sideChats({ botId: botId!, temporary: true }),
  });
  const show = useCallback(
    (next: SideChatSelection) => {
      select(next);
      setPanel("side-chat");
    },
    [setPanel],
  );
  const receiptsByMessage = useMemo(() => {
    const links = new Map<string, React.ReactNode[]>();
    if (threadId && botId) {
      const ends = temporaryChatEnds(receipts ?? [], i18n.locale);
      for (const chat of receipts ?? []) {
        const rows = links.get(chat.messageId) ?? [];
        rows.push(
          <Button
            key={chat.id}
            variant="ghost"
            size="sm"
            className="max-w-full text-muted-foreground"
            onClick={() =>
              show({ threadId, sideThreadId: chat.id, temporaryUntil: chat.temporaryUntil })
            }
          >
            {chat.temporaryUntil ? temporaryChatTitle() : <Trans>Side chat</Trans>}
            {/* 임시 대화는 나눈 말 대신 언제까지인지 보인다. */}
            <span className="truncate">{ends.get(chat.id) ?? chat.question}</span>
            <span aria-hidden>›</span>
          </Button>,
        );
        links.set(chat.messageId, rows);
      }
    }
    return links;
  }, [threadId, botId, receipts, show, i18n.locale]);
  /** 대화를 열고, 곁가지에서 온 것이면 그 옆에 곁가지도 연다. */
  const openBeside = (path: string, botId: string, sideThreadId?: string, until?: string) => {
    const open = () => navigate(path);
    const mainThreadId = bots.find(({ id }) => id === botId)?.threadId;
    if (!userId || !spaceId || !sideThreadId || !mainThreadId) return open();
    select({ threadId: mainThreadId, sideThreadId, temporaryUntil: until });
    openPanelInChat(rightPanelStorageKey(userId, spaceId, "bot", botId), "side-chat", open);
  };
  const temporaryChat = useTemporaryChatStart({
    rpc,
    queries,
    spaceId,
    main: { botId, threadId, messageId },
    botName: (bot) => bots.find(({ id }) => id === bot)?.name,
    show: ({ id: sideThreadId, botId: bot, temporaryUntil }) => {
      if (threadId && bot === botId) return show({ threadId, sideThreadId, temporaryUntil });
      openBeside(`/app/${bot}`, bot, sideThreadId, temporaryUntil);
    },
  });
  return {
    temporaryChat,
    /** Opens the chat an approval waits in, with its side chat beside it. */
    openApproval(item: PendingApproval) {
      if (!userId || !spaceId) return;
      const { bot, chat } = item;
      const sideThreadId = chat.kind === "bot" ? chat.sideThreadId : undefined;
      openBeside(approvalPath(item, spaceId), bot.id, sideThreadId);
    },
    /** 누른 알림이 온 대화를 연다. 다른 공간의 대화면 그 공간으로 옮긴다. */
    openAlert(
      alert: Parameters<typeof chatAlertRoute>[0] &
        Partial<Pick<ChatAlert, "sideThreadId" | "spaceId">>,
      openSpaceChat: (spaceId: string, path: string) => void,
    ) {
      const path = chatAlertRoute(alert);
      if (alert.spaceId && alert.spaceId !== spaceId) openSpaceChat(alert.spaceId, path);
      else openBeside(path, alert.botId, alert.sideThreadId);
    },
    /** 작업이 돈 대화를 연다. */
    openRun({ botId, groupId, sideThreadId, waitingMessageId }: RunActivityRow) {
      const path = groupId ? `/app/g/${groupId}` : `/app/${botId}`;
      // 곁가지의 질문은 본 대화에 없다.
      const messageId = sideThreadId ? undefined : waitingMessageId;
      const at = messageId ? `?m=${encodeURIComponent(messageId)}` : "";
      openBeside(`${path}${at}`, botId, sideThreadId);
    },
    receipts: receiptsByMessage,
    panel: (
      options: Pick<
        import("./side-chat-panel").SideChatProps,
        "composerOptions" | "composerProps" | "transcriptProps"
      >,
    ) =>
      botId && selection && selection.threadId === threadId
        ? {
            ...options,
            sideThreadId: selection.sideThreadId,
            temporaryUntil: selection.temporaryUntil,
            focusInput: temporaryChat.focusInput,
            onSaved: refetch,
          }
        : undefined,
    start:
      botId && threadId && messageId
        ? async (question: string, clientNonce?: string) => {
            try {
              const { id } = await rpc.threads.startSideChat({ botId, messageId, clientNonce });
              show({ threadId, sideThreadId: id });
              if (question) {
                await rpc.threads.send({
                  botId,
                  sideThreadId: id,
                  expectedThreadId: id,
                  text: question,
                  clientNonce,
                });
                void refetch();
              }
              return true;
            } catch (error) {
              toast.error(errorText(error, t`Couldn’t start the side chat.`));
              return false;
            }
          }
        : undefined,
  };
}
