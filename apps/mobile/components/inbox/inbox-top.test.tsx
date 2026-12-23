// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({ approvals: undefined as number | undefined, pins: 0 }));
vi.mock("../../lib/inbox/pending-approvals", () => ({
  usePendingApprovals: () => ({}),
  pendingApprovalCount: () => shown.approvals,
}));
vi.mock("./pending-approvals", () => ({ PendingApprovalsRow: () => null }));
vi.mock("./pinned-pages-section", () => ({
  PinnedPagesSection: () => null,
  usePinnedPages: () => Array.from({ length: shown.pins }),
}));

import { useInboxTop } from "./inbox-top";

function top(approvals: number | undefined, pins: number, showPins = true) {
  Object.assign(shown, { approvals, pins });
  const Probe = () => useInboxTop(true, showPins);
  return renderToStaticMarkup(<Probe />);
}

it("changes whenever its height does, so the iOS list measures its header again", () => {
  expect(top(undefined, 0)).toBe("");
  expect(top(undefined, 2, false)).toBe("");
  const heights = [top(3, 0), top(undefined, 1), top(undefined, 2), top(3, 2)];
  expect(new Set(["", ...heights]).size).toBe(5);
  // The number in the row does not change how tall it is.
  expect(top(0, 0)).toBe(top(12, 0));
});
