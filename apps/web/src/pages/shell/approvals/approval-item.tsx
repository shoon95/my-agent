import type { PendingApproval } from "@rakazo/contracts";
import { leftOutReason } from "@rakazo/i18n/approval-action";
import { BotAvatar, Checkbox, Label } from "@rakazo/ui-web";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { ApprovalRedo } from "../../../components/messages/ApprovalRedo";
import { AskCard } from "../../../components/messages/AskCard";
import { OutgoingDraftCard } from "../../../components/messages/OutgoingDraftCard";
import { formatRelativeTime } from "../../../lib/locale/relative-time";
import { useQueryUserId } from "../../../lib/query/query";
import { useSpaceRpc } from "../../../lib/query/space-rpc";
import { approvalTarget } from "./approval-target";

/** One card as its chat shows it, under a line that says whose it is and opens it there. */
export function ApprovalItem({
  item,
  pick,
  onAnswer,
  onOpen,
}: {
  item: PendingApproval;
  /** Given while several cards are being picked: that line is then the card's checkbox. */
  pick?: { picked: boolean; alone: boolean; toggle: () => void };
  /** Left out of a card nobody answered in time. */
  onAnswer?: (answer: string) => Promise<void>;
  onOpen: () => void;
}) {
  const id = useId();
  const rpc = useSpaceRpc();
  const viewerId = useQueryUserId() ?? undefined;
  const { bot, chat, message } = item;
  const [block] = message.blocks;
  if (block?.kind !== "ask") return null;
  const target = approvalTarget(item);
  const row = "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start";
  const line = (
    <>
      <BotAvatar identity={bot.id} color={bot.color} avatarSet={bot.avatarSet} size={24} />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 break-words text-body font-medium text-foreground">
          {bot.name}
        </span>
        {chat.kind === "bot" ? null : (
          <span className="min-w-0 break-words text-body-sm text-muted-foreground">
            {chat.name}
          </span>
        )}
        <span className="ms-auto text-body-sm font-normal text-muted-foreground">
          {pick?.picked && pick.alone
            ? leftOutReason("single")
            : formatRelativeTime(message.createdAt)}
        </span>
      </span>
    </>
  );
  const card = {
    block,
    canAnswer: Boolean(onAnswer),
    answersHidden: Boolean(pick),
    onAnswer: (answer: string) => onAnswer?.(answer) ?? Promise.resolve(),
  };
  return (
    <li>
      {pick ? (
        <Label id={`${id}-line`} className={`${row} cursor-pointer hover:bg-accent`}>
          <Checkbox
            aria-labelledby={`${id}-line ${id}-card`}
            checked={pick.picked}
            onCheckedChange={pick.toggle}
          />
          {line}
        </Label>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className={`${row} outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring`}
        >
          {line}
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
          />
        </button>
      )}
      <div id={`${id}-card`} className="mt-1 px-2">
        {block.outgoingDraft ? (
          <OutgoingDraftCard {...card} />
        ) : (
          <AskCard {...card} canDismiss={false} onDismiss={() => Promise.resolve()} rpc={rpc} />
        )}
        {"externalConversationId" in target ? null : (
          <ApprovalRedo block={block} viewerId={viewerId} target={target} messageId={message.id} />
        )}
      </div>
    </li>
  );
}
