// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const deleting = vi.hoisted(() => ({ spaces: new Map<string, { spaceId?: string }>() }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Pressable: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) => (
    <button type="button" disabled={disabled}>
      {children}
    </button>
  ),
  StyleSheet: { create: (styles: unknown) => styles },
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../../lib/api/user-error", () => ({ errorText: () => "" }));
vi.mock("../../lib/bots/bot-lifecycle", () => ({
  pendingBotDeletions: () => deleting.spaces,
  spacesMayShareGroups: (a?: string, b?: string) => !a || !b || a === b,
  subscribeBotDeletion: () => () => {},
}));
vi.mock("../../lib/inbox/archived/archive-notice", () => ({
  useArchiveNotice: () => ({
    kind: "bot",
    name: "여행",
    groupIds: [],
    spaceId: "s1",
    undo: vi.fn(),
  }),
}));

import { ArchiveNotice } from "./archive-notice";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const undoDisabled = (spaceId?: string) => {
  deleting.spaces = new Map(spaceId ? [["b", { spaceId }]] : []);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ArchiveNotice bottom={0} />));
  const { disabled } = container.querySelector("button")!;
  act(() => root.unmount());
  return disabled;
};

it("holds undo while a bot in the same space is being deleted", () => {
  expect(undoDisabled()).toBe(false);
  expect(undoDisabled("s2")).toBe(false);
  expect(undoDisabled("s1")).toBe(true);
});
