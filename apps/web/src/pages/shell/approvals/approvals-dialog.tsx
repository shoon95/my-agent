import { Plural, Trans } from "@lingui/react/macro";
import { useCardsMoved, usePickedApprovals } from "@rakazo/chat-ui/hooks";
import type { AnswerApprovalsInput, PendingApproval, WaitingApproval } from "@rakazo/contracts";
import { plainCardTitle } from "@rakazo/core";
import { leftOutReasons } from "@rakazo/i18n/approval-action";
import { askRows, wordAsk } from "@rakazo/i18n/approval-card";
import { Button, Checkbox, Empty, EmptyDescription, Label, toast } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import {
  approvalActionLabel,
  formatAnsweredState,
  moreLabel,
} from "../../../components/messages/AskCard";
import { AskDetail } from "../../../components/messages/AskDetail";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { ApprovalItem } from "./approval-item";
import { approvalsTitle, approvalTarget } from "./approval-target";

type Asked = { answer: AnswerApprovalsInput["answer"]; cards: WaitingApproval[] };

/** Every approval waiting for this person across the Space's chats, answered one by one or together. */
export function ApprovalsDialog({
  onClose,
  onOpenApproval,
}: {
  onClose: () => void;
  onOpenApproval: (item: PendingApproval) => void;
}) {
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const approvals = useSpaceQueries().runs.approvals.queryOptions();
  const list = useQuery({ ...approvals, refetchOnWindowFocus: "always" });
  const cards = list.data?.waiting.cards ?? [];
  const pick = usePickedApprovals(cards);
  const { picking, chosen } = pick;
  // Missed ones can no longer be answered, so they are not among the cards to pick from.
  const missed = picking ? undefined : list.data?.expired;
  const more = (list.data?.waiting.more ?? 0) + (missed?.more ?? 0);
  const shown = [...cards, ...(missed?.cards ?? [])].map(({ message }) => message.id);
  const order = [...shown, ...(picking ? ["picking"] : [])].join();
  const moved = useCardsMoved(order);
  const listRef = useRef<HTMLUListElement>(null);
  // An answered card takes the focused button with it, which must not leave focus behind the dialog.
  useEffect(() => {
    if (document.activeElement === document.body) listRef.current?.focus({ preventScroll: true });
  }, [order]);
  /** The cards as the confirmation shows them, which is what the answer is for. */
  const [asked, setAsked] = useState<(Asked & { opener: HTMLButtonElement }) | null>(null);

  /** Takes answered cards off the list, without waiting for it to be read again. */
  const drop = (messageIds: string[]) =>
    queryClient.setQueryData(approvals.queryKey, (lists) => {
      if (!lists) return lists;
      const left = lists.waiting.cards.filter(({ message }) => !messageIds.includes(message.id));
      return { ...lists, waiting: { ...lists.waiting, cards: left } };
    });
  const readAgain = () => void queryClient.invalidateQueries({ queryKey: approvals.queryKey });

  async function answerOne(item: WaitingApproval, answer: string) {
    const { id: messageId, runId, blocks } = item.message;
    const [card] = blocks;
    if (!runId || card?.kind !== "ask") return;
    const input = { runId, messageId, approvalEffectId: card.approvalEffectId, answer };
    const target = approvalTarget(item);
    try {
      await ("externalConversationId" in target
        ? rpc.externalConversations.answer({ ...target, ...input })
        : rpc.threads.answer({ ...target, ...input }));
      drop([messageId]);
    } finally {
      readAgain();
    }
  }

  const together = useSave({
    save: async (input: Asked, client) => {
      const { results } = await client.runs.answerApprovals({
        answer: input.answer,
        cards: input.cards.map((item) => ({
          target: approvalTarget(item),
          runId: item.message.runId!,
          messageId: item.message.id,
          digest: item.digest,
        })),
      });
      const over = results.filter(({ outcome }) => outcome === "done" || outcome === "settled");
      drop(over.map(({ messageId }) => messageId));
      return results.map(({ outcome }) => outcome);
    },
    stale: [approvals.queryKey],
    onSaved: (outcomes, { answer }) => {
      setAsked(null);
      const done = outcomes.filter((outcome) => outcome === "done").length;
      if (done === outcomes.length) return pick.cancel();
      toast.warning(`${formatAnsweredState(answer, true)} ${done}/${outcomes.length}`, {
        description: <span className="whitespace-pre-line">{leftOutReasons(outcomes)}</span>,
      });
    },
    onFailed: readAgain,
  });

  const alone = chosen.filter((item) => !item.together);
  const count = asked?.cards.length ?? 0;
  return (
    <OverlayDialog
      size="lg"
      testId="approvals"
      title={approvalsTitle()}
      onClose={onClose}
      headerActions={
        picking || pick.canPick ? (
          <Button
            variant={picking ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={picking}
            onClick={picking ? pick.cancel : pick.start}
          >
            <Trans>Select</Trans>
          </Button>
        ) : null
      }
      footer={
        picking ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Label className="min-h-8 text-foreground">
              <Checkbox
                checked={chosen.length === cards.length}
                indeterminate={chosen.length > 0 && chosen.length < cards.length}
                onCheckedChange={pick.toggleAll}
              />
              <Trans>All</Trans>
            </Label>
            <span
              role="status"
              className="flex flex-1 basis-48 flex-wrap gap-x-3 text-body-sm text-muted-foreground"
            >
              <span className="tabular-nums">{`${chosen.length}/${cards.length}`}</span>
              {alone.length ? <span>{leftOutReasons(alone.map(() => "single"))}</span> : null}
            </span>
            <div className="ms-auto flex gap-2">
              {(["allow", "deny"] as const).map((answer) => (
                <Button
                  key={answer}
                  variant={answer === "deny" ? "default" : "secondary"}
                  disabled={!chosen.length || (answer === "allow" && alone.length > 0)}
                  onClick={({ currentTarget: opener }) =>
                    setAsked({ answer, cards: chosen, opener })
                  }
                >
                  {approvalActionLabel(answer, "")}
                </Button>
              ))}
            </div>
          </div>
        ) : null
      }
    >
      {list.isError && !list.data ? (
        <Notice tone="error">{errorText(list.error)}</Notice>
      ) : list.data && !cards.length && !missed?.cards.length ? (
        <Empty>
          <EmptyDescription>
            <Trans>Nothing is waiting on you here.</Trans>
          </EmptyDescription>
        </Empty>
      ) : null}
      <ul
        ref={listRef}
        tabIndex={-1}
        aria-label={approvalsTitle()}
        aria-busy={moved}
        className="-mx-2 space-y-5 outline-none aria-busy:pointer-events-none"
      >
        {cards.map((item) => (
          <ApprovalItem
            key={item.message.id}
            item={item}
            pick={
              picking
                ? {
                    picked: chosen.includes(item),
                    alone: !item.together,
                    toggle: () => pick.toggle(item.message.id),
                  }
                : undefined
            }
            onAnswer={(answer) => answerOne(item, answer)}
            onOpen={() => onOpenApproval(item)}
          />
        ))}
        {missed?.cards.map((item) => (
          <ApprovalItem key={item.message.id} item={item} onOpen={() => onOpenApproval(item)} />
        ))}
      </ul>
      {more ? (
        <p className="pt-5 text-center text-body-sm text-muted-foreground">{moreLabel(more)}</p>
      ) : null}
      {asked ? (
        <ConfirmDialog
          title={
            asked.answer === "deny" ? (
              <Plural value={count} one="Deny # request?" other="Deny # requests?" />
            ) : (
              `${approvalActionLabel("allow", "")} (${count})`
            )
          }
          confirmLabel={approvalActionLabel(asked.answer, "")}
          variant={asked.answer === "deny" ? "destructive" : "default"}
          busy={together.pending}
          error={together.error ? errorText(together.error) : null}
          onCancel={() => {
            setAsked(null);
            together.reset();
          }}
          onConfirm={() => together.run(asked)}
          finalFocus={() =>
            asked.opener.isConnected && !asked.opener.disabled ? asked.opener : listRef.current
          }
        >
          {asked.answer === "allow" ? <Requests cards={asked.cards} /> : null}
        </ConfirmDialog>
      ) : null}
    </OverlayDialog>
  );
}

/** What one press would allow, as each card shows it, with its details a press away. */
function Requests({ cards }: { cards: WaitingApproval[] }) {
  return (
    <ul className="max-h-[min(20rem,40dvh)] space-y-3 overflow-y-auto text-body-sm">
      {cards.map(({ bot, message }) => {
        const [block] = message.blocks;
        if (block?.kind !== "ask") return null;
        const card = wordAsk(block);
        return (
          <li key={message.id} className="break-words border-s-2 border-border ps-3">
            <p className="text-foreground">
              {bot.name}: {plainCardTitle(card.text)}
            </p>
            {block.detailFolded ? (
              <AskDetail
                rows={askRows(block)}
                folded
                className="break-words font-sans text-body-sm"
              />
            ) : (
              <p className="whitespace-pre-wrap text-muted-foreground">{card.detail}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
