import { useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { IconTooltip } from "../../../components/IconTooltip";
import { expiredLabel } from "../../../components/messages/AskCard";
import { useSpaceQueries } from "../../../lib/query/query";
import { approvalsTitle } from "../approvals/approval-target";
import { sidebarRowClass } from "./sidebar-pins";

/** The way from any chat to every approval in the Space, while there is one. */
export function SidebarApprovals({ mini, onOpen }: { mini: boolean; onOpen: () => void }) {
  const { data } = useQuery({
    ...useSpaceQueries().runs.approvals.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  const count = data ? data.waiting.cards.length + data.waiting.more : 0;
  if (!count && !data?.expired.cards.length) return null;
  const title = approvalsTitle();
  // The number is what still waits for an answer; missed ones alone say so in words.
  const value = count ? String(count) : expiredLabel();
  const row = (
    <button
      type="button"
      data-testid="sidebar-approvals"
      aria-label={`${title}, ${value}`}
      onClick={onOpen}
      className={`mb-1 ${sidebarRowClass(mini)}`}
    >
      <ShieldCheck
        size={15}
        strokeWidth={1.75}
        aria-hidden="true"
        className="shrink-0 text-muted-foreground"
      />
      {mini ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span className="shrink-0 text-body-sm tabular-nums text-muted-foreground">{value}</span>
        </>
      )}
    </button>
  );
  return mini ? (
    <IconTooltip label={`${title}, ${value}`} side="inline-end">
      {row}
    </IconTooltip>
  ) : (
    row
  );
}
