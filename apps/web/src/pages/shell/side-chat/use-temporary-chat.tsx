import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import { chatThreadKey } from "@rakazo/core";
import {
  endedChatText,
  temporaryChatDeletionNotice,
  temporaryChatNotice,
  temporaryChatTitle,
} from "@rakazo/i18n/temporary-chat";
import { Button, toast } from "@rakazo/ui-web";
import { Info } from "lucide-react";
import type { ComponentProps } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { CopyButton } from "../../../components/CopyButton";
import {
  readComposerDraft,
  subscribeComposerDraftAccepted,
  subscribeComposerDraftReplaced,
} from "../../../lib/composer/composer-draft";
import { useSave } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import type { ArmedQuote } from "../composer/use-composer-actions";
import type { Deletion } from "./ended-temporary-chats";
import {
  checkTemporaryChat,
  deleteTemporaryChat,
  showTemporaryChat,
} from "./ended-temporary-chats";

/** `here`: 이 판에서 지웠다. */
type TemporaryChatEnd = { here: boolean };

/**
 * 웹에서 임시 대화를 지우는 하나뿐인 길. 늘 무엇이 남는지 먼저 알리고, "삭제"를 눌러야 지운다.
 * `onDeleted`는 다른 곳에서 먼저 지운 대화였으면 거짓을 받는다.
 */
export function useDeleteTemporaryChat(rpc: Deletion["rpc"], onDeleted: (here: boolean) => void) {
  const { t } = useLingui();
  const [asked, setAsked] = useState<{ title: string; target: Deletion["target"] }>();
  const { run, pending } = useSave({
    save: (target: Deletion["target"]) =>
      deleteTemporaryChat({ rpc, target }).catch((error) => {
        // 판을 떠난 뒤에도 알린다. 모르면 지워진 줄 안다.
        toast.error(t`Could not remove`, { description: errorText(error) });
        throw error;
      }),
    onSaved: (here) => {
      setAsked(undefined);
      onDeleted(here);
    },
  });
  return {
    ask: (title: string, target: Deletion["target"]) => setAsked({ title, target }),
    pending,
    dialog: asked ? (
      <ConfirmDialog
        title={asked.title}
        description={temporaryChatDeletionNotice()}
        confirmLabel={t`Delete`}
        busy={pending}
        onCancel={() => setAsked(undefined)}
        onConfirm={() => run(asked.target)}
      />
    ) : null,
  };
}

/** 곁가지 판이 임시 대화일 때 보이는 것. 보통 곁가지에는 아무것도 주지 않는다. */
export function useTemporaryChat({
  rpc,
  target,
  temporary,
  until,
  quotes,
  onClose,
  onDeleted,
}: Pick<Parameters<typeof showTemporaryChat>[0], "rpc" | "target"> & {
  temporary: boolean;
  /** 서버가 지울 시각. */
  until: string | null | undefined;
  /** 다음에 보낼 글에 붙인 인용. 그 댓글은 입력칸의 글과 따로 있다. */
  quotes: readonly ArmedQuote[];
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { botId, sideThreadId } = target;
  const [end, setEnd] = useState<TemporaryChatEnd>();
  const draftKey = chatThreadKey(`bot:${botId}`, sideThreadId);
  /** 보내지 못하고 남아 돌려주는 글. 인용한 봇의 말은 사람이 쓴 글이 아니라 뺀다. */
  const unsent = () =>
    [...quotes.map(({ comment }) => comment), readComposerDraft(draftKey)]
      .filter(Boolean)
      .join("\n\n");
  // 보내던 글을 서버가 받았거나 받지 못했다는 답은 끝난 뒤에도 온다. 받은 글은 지워지고, 받지 못한
  // 글은 쓰던 글 앞에 돌아왔으니 다시 읽는다.
  useEffect(() => {
    if (!end) return;
    const reread = () => setEnd({ ...end });
    const stopAccepted = subscribeComposerDraftAccepted(draftKey, reread);
    const stopReplaced = subscribeComposerDraftReplaced(draftKey, reread);
    return () => {
      stopAccepted();
      stopReplaced();
    };
  }, [end, draftKey]);
  useEffect(() => {
    if (!temporary) return;
    const onEnded = () => setEnd((end) => end ?? { here: false });
    return showTemporaryChat({ rpc, target, onEnded });
  }, [temporary, sideThreadId, rpc]);
  // 시계가 빨라 아직 끝나지 않았으면, 서버가 지울 때 소식이 온다.
  const left = useMemo(() => (until ? Math.max(0, Date.parse(until) - Date.now()) : null), [until]);
  useTimeout(() => void checkTemporaryChat(sideThreadId), left);
  const deletion = useDeleteTemporaryChat(rpc, (here) => {
    if (!here) return;
    onDeleted();
    if (unsent()) return setEnd({ here });
    toast.success(endedChatText(here));
    onClose();
  });
  // 지우는 동안 온 소식으로 "더는 볼 수 없다"고 했다가 "지웠다"로 바꾸지 않는다.
  const ended = deletion.pending ? undefined : end;
  if (!temporary) return {};
  const ask = () => deletion.ask(temporaryChatTitle(), target);
  return {
    ended: ended && <EndedTemporaryChat {...ended} text={unsent()} />,
    remove: !ended && (
      <>
        <Button variant="destructive-ghost" size="sm" onClick={ask}>
          <Trans>Delete</Trans>
        </Button>
        {deletion.dialog}
      </>
    ),
    notice: <TemporaryChatNotice onClick={ask} />,
  };
}

/** 안내를 누르면 지우는 창이 열려, 지워도 무엇이 남는지 읽을 수 있다. */
function TemporaryChatNotice(props: Pick<ComponentProps<"button">, "onClick">) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className="flex w-full items-center justify-center gap-1.5 text-body-sm text-muted-foreground"
      {...props}
    >
      {temporaryChatNotice()}
      <Info aria-hidden className="size-3.5 shrink-0" />
    </button>
  );
}

/** 끝난 임시 대화. 나눈 말은 없고, 보내지 못한 글이 있으면 돌려준다. */
function EndedTemporaryChat({ here, text }: TemporaryChatEnd & { text: string }) {
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // 쓰던 입력칸이 없어져 갈 곳을 잃은 초점만 옮긴다. 화면 읽기가 이 글을 읽는다.
    if (document.activeElement === document.body) message.current?.focus();
  }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center gap-3 overflow-y-auto pt-16">
      <p
        ref={message}
        tabIndex={-1}
        role="status"
        className="text-center text-body text-muted-foreground outline-none"
      >
        {endedChatText(here)}
      </p>
      {text ? (
        <>
          <CopyButton text={text} variant="secondary" />
          <p
            dir="auto"
            className="w-full rounded-2xl bg-muted p-4 text-body break-words whitespace-pre-wrap"
          >
            {text}
          </p>
        </>
      ) : null}
    </div>
  );
}
