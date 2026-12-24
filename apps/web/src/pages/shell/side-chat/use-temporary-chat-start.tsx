import { useLingui } from "@lingui/react/macro";
import { openTemporaryChatOrList } from "@rakazo/core";
import {
  temporaryChatChoices,
  temporaryChatLabel,
  temporaryChatLimitNotice,
  temporaryChatOpenError,
  temporaryChatTitle,
} from "@rakazo/i18n/temporary-chat";
import { bestEffort } from "@rakazo/logging/best-effort";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { SpaceQueries } from "../../../lib/query/query";
import { useSave } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { startsTyping } from "../shell-shortcuts";
import { answerTime } from "./ended-temporary-chats";
import { useDeleteTemporaryChat } from "./use-temporary-chat";

type OpenChats = Readonly<Awaited<ReturnType<RpcClient["threads"]["temporaryChats"]>>>;
type Shown = { id: string; botId: string; temporaryUntil: string };
/** 임시 대화를 매달 메시지와 그 본 대화. */
type Anchor = { botId: string; threadId: string; messageId: string };

type Options = {
  rpc: Pick<RpcClient, "threads">;
  queries: SpaceQueries;
  spaceId: string | null;
  /** 보고 있는 본 대화와 마지막 메시지. 그룹에는 봇이 없고, 읽는 중이면 비어 있다. */
  main: Partial<Anchor>;
  /** 웹에서 본 대화를 열 수 있는 봇의 이름. 보관한 봇이면 없다. */
  botName: (botId: string | null) => string | undefined;
  /** 그 봇의 본 대화 옆에 연다. */
  show: (chat: Shown) => void;
};

/**
 * 본 대화에서 임시 대화를 연다. 못 열면 까닭만 알리고 보통 곁가지로 대신 열지 않는다. 상한이 찼으면
 * 열어 둔 것을 보이고, 고른 것을 연다: 말을 보이지 않는 목록에서 바로 지우면 엉뚱한 대화를 되돌릴 수
 * 없이 잃는다. 웹에서 열 수 없는 대화만 여기서 확인을 받아 지운다.
 */
export function useTemporaryChatStart({ rpc, queries, spaceId, main, botName, show }: Options) {
  const { t, i18n } = useLingui();
  const { botId, threadId, messageId } = main;
  // 답이 올 때 보고 있는 대화는 누를 때와 다를 수 있다.
  const now = useRef({ threadId, botName, show });
  now.current = { threadId, botName, show };
  /** 열고 있는 대화. 판의 입력칸으로 초점을 옮기고 나면 비운다. */
  const target = useRef<{ botId: string; id?: string }>(null);
  /**
   * 그동안 초점이 머무는 글. 본 대화의 입력칸에 두면 그사이 쓴 말이 본 대화로 간다. 알림은 제게서
   * 나가는 초점을 한 번 앞 자리로 되돌리므로 두 번 옮긴다.
   */
  const waiting = useRef<HTMLParagraphElement>(null);
  const wait = () => {
    waiting.current?.focus();
    waiting.current?.focus();
  };
  const open = (chat: Shown) => {
    target.current = chat;
    wait();
    now.current.show(chat);
  };
  const support = useQuery({
    queryKey: queries.threads.temporaryChatSupport.queryKey({ input: { botId: botId! } }),
    enabled: Boolean(botId),
    queryFn: () => rpc.threads.temporaryChatSupport({ botId: botId! }),
  });
  const [refused, setRefused] = useState<{ anchor: Anchor; text: string; open: OpenChats }>();
  /** 이 요청은 끝났다. 그새 다른 대화를 열고 있으면 그 입력칸은 계속 기다린다. 이미 연 대화에는 id가 있다. */
  const release = ({ botId }: Anchor) => {
    if (target.current?.botId === botId && !target.current.id) target.current = null;
  };
  const refuse = (anchor: Anchor, text: string, open: OpenChats = []) => {
    release(anchor);
    if (now.current.threadId === anchor.threadId) return setRefused({ anchor, text, open });
    toast.error(temporaryChatTitle(), { description: text });
  };
  const opening = useSave({
    // 새 브라우저는 처음 다른 봇으로 갈 때 공간을 고른다. 고른 공간을 따르면 그때 온 답을 버린다.
    spaceId,
    save: ({ botId, messageId }: Anchor) =>
      openTemporaryChatOrList(
        async () => {
          const chat = await rpc.threads.openTemporaryChat({ botId, messageId }, answerTime());
          // 프록시의 로그인 화면은 200으로 와서 실패로 보이지 않지만 연 것도 아니다.
          if (!chat?.id) throw new Error();
          return { ...chat, botId };
        },
        async () => {
          const list = rpc.threads.temporaryChats(undefined, answerTime());
          const open = await bestEffort("read open temporary chats", list);
          return Array.isArray(open) ? open : undefined;
        },
      ),
    onSaved: ({ chat, full }, anchor) => {
      if (!chat) return refuse(anchor, temporaryChatLimitNotice(), full);
      if (now.current.threadId === anchor.threadId) return open(chat);
      // 그새 다른 대화로 갔으면 화면을 바꾸지 않고, 연 것만 알린다.
      release(anchor);
      const name = now.current.botName(chat.botId) ?? "";
      const [opened] = temporaryChatChoices([{ ...chat, botName: name }], i18n.locale);
      toast(temporaryChatTitle(), {
        description: opened!.text,
        action: { label: t`Open`, onClick: () => open(chat) },
      });
    },
    onFailed: (error, anchor) => refuse(anchor, temporaryChatOpenError(error)),
  });
  const [next, setNext] = useState<Anchor>();
  // 입력칸은 `/`로 쓴 글자를 지우며 초점을 다시 가져가므로, 다 그린 뒤에 옮긴다.
  useEffect(() => {
    if (!next) return;
    target.current = next;
    wait();
    // 다른 대화의 답을 기다리는 중이면 그 답이 온 뒤에 연다.
    if (opening.pending && opening.input?.threadId !== next.threadId) return;
    setNext(undefined);
    opening.run(next);
  }, [next, opening.pending]);
  /** 누른 자리. 못 열면 돌아간다. */
  const from = useRef<HTMLElement>(null);
  const close = () => setRefused(undefined);
  // 자리가 났으니 열려던 것을 연다. 다른 기기에서 먼저 지웠어도 같다.
  const deletion = useDeleteTemporaryChat(rpc, () => {
    close();
    setNext(refused!.anchor);
  });
  const view = (
    <>
      <p
        ref={waiting}
        tabIndex={-1}
        role="status"
        className="sr-only"
        onFocus={() => {
          // 기다리는 것이 없으면, 창이 닫히며 돌려준 초점이다.
          if (!target.current) from.current?.focus();
        }}
        onKeyDown={(event) => {
          // 셸은 입력칸 밖에서 친 글자를 본 대화의 입력칸으로 보낸다. 열러 간 본 대화는 아직 읽는 중일 수 있다.
          const here = !threadId || target.current?.botId === botId;
          if (target.current && here && startsTyping(event.nativeEvent)) event.preventDefault();
        }}
      >
        {opening.pending ? temporaryChatTitle() : null}
      </p>
      {refused && refused.anchor.threadId === threadId ? (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>{temporaryChatTitle()}</DialogTitle>
              <DialogDescription>{refused.text}</DialogDescription>
            </DialogHeader>
            {refused.open.length ? (
              <ul className="-mx-2.5 max-h-80 overflow-y-auto">
                {temporaryChatChoices(refused.open, i18n.locale).map((row) => {
                  const { id: sideThreadId, botId } = row.chat;
                  const bot = botName(botId) && botId;
                  const choose = () => {
                    if (!bot) return deletion.ask(row.text, { botId, sideThreadId });
                    close();
                    open({ ...row.chat, botId: bot });
                  };
                  return (
                    <li key={sideThreadId}>
                      <Button
                        variant="ghost"
                        className="h-auto w-full justify-between py-2"
                        aria-label={row.text}
                        onClick={choose}
                      >
                        <span className="flex min-w-0 flex-col items-start">
                          <span dir="auto" className="max-w-full truncate">
                            {row.title}
                          </span>
                          <span className="text-body-sm text-muted-foreground">{row.status}</span>
                        </span>
                        {bot ? <span aria-hidden>›</span> : <Trash2 aria-hidden />}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <DialogFooter showCloseButton />
            {deletion.dialog}
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
  // 옛 서버(404)이거나 아직 답을 모르면 단추를 보이지 않는다.
  if (!botId || !threadId || !messageId || !support.data) return { view, focusInput: target };
  const offer = {
    label: temporaryChatLabel(support.data.refusal),
    /** 까닭이 있어도 서버에 새로 묻는다. 방금 모델을 바꿨을 수 있다. */
    start: (id = messageId) => {
      // 메뉴에서 눌렀으면 메뉴를 연 단추다.
      const menu = document.querySelector('[aria-haspopup="menu"][aria-expanded="true"]');
      from.current = (menu ?? document.activeElement) as HTMLElement | null;
      setNext({ botId, threadId, messageId: id });
    },
    refresh: support.refetch,
  };
  return { view, focusInput: target, offer };
}

export type TemporaryChatStart = ReturnType<typeof useTemporaryChatStart>;

/** 이 대화에서 임시 대화를 여는 길. 그룹과 곁가지 안에는 없다. */
export const TemporaryChatStartContext = createContext<TemporaryChatStart | undefined>(undefined);

/** 메뉴가 열릴 때 부른다. 그새 모델을 바꿨을 수 있어 까닭을 새로 읽는다. */
export function useTemporaryChatMenu() {
  const temporaryChat = useContext(TemporaryChatStartContext)?.offer;
  useEffect(() => void temporaryChat?.refresh(), []);
  return temporaryChat;
}
