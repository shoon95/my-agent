import { pendingApprovalCount, usePendingApprovals } from "../../lib/inbox/pending-approvals";
import { PendingApprovalsRow } from "./pending-approvals";
import { PinnedPagesSection, usePinnedPages } from "./pinned-pages-section";

/** Whether the chat list has anything above its chats: approvals, or pinned pages when shown. */
export function useInboxTop(enabled: boolean, pins: boolean): boolean {
  const approvals = pendingApprovalCount(usePendingApprovals(enabled).data) !== undefined;
  const pinned = usePinnedPages(enabled).length > 0;
  return approvals || (pins && pinned);
}

export function InboxTop({ pins }: { pins: boolean }) {
  return (
    <>
      <PendingApprovalsRow />
      <PinnedPagesSection enabled={pins} />
    </>
  );
}
