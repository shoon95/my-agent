import { pendingApprovalCount, usePendingApprovals } from "../../lib/inbox/pending-approvals";
import { PendingApprovalsRow } from "./pending-approvals";
import { PinnedPagesSection, usePinnedPages } from "./pinned-pages-section";

/**
 * What the chat list has above its chats: approvals, and pinned pages when shown. Empty when
 * nothing, and different whenever its height is, for the iOS list to measure its header again.
 */
export function useInboxTop(enabled: boolean, pins: boolean): string {
  const approvals = pendingApprovalCount(usePendingApprovals(enabled).data) !== undefined;
  const pinned = usePinnedPages(enabled).length;
  return [approvals && "approvals", pins && pinned].filter(Boolean).join();
}

export function InboxTop({ pins }: { pins: boolean }) {
  return (
    <>
      <PendingApprovalsRow />
      <PinnedPagesSection enabled={pins} />
    </>
  );
}
