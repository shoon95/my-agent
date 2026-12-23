// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { AlertButton } from "react-native";
import { Alert } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteSideChat } from "../../lib/thread/side-chat-kind";
import { useTemporaryChat } from "./temporary-chat";

const sent = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Pressable: (props: { children?: ReactNode; onPress?: () => void; accessibilityHint?: string }) =>
    createElement(
      "button",
      { type: "button", onClick: props.onPress, title: props.accessibilityHint },
      props.children,
    ),
  ScrollView: "div",
  Text: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));
vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../../lib/layout/content-bottom-inset", () => ({ useContentBottomInset: () => 0 }));
vi.mock("../../lib/native/announce", () => ({ announceToScreenReader() {} }));
vi.mock("../../lib/api/user-error", () => ({ errorText: String }));
vi.mock("../../lib/composer/composer-draft", () => ({ composerDraftScope: () => undefined }));
vi.mock("../../lib/thread/send/returned-text", () => ({ useReturnedText: () => "" }));
vi.mock("../../lib/thread/side-chat-end", () => ({
  cancelOr: (button: AlertButton) => [{ text: "Cancel", style: "cancel" }, button],
  closeSideChat: (_id: string, close: () => unknown) => close(),
}));
vi.mock("../../lib/query/query", () => ({
  useSave: ({ save }: { save: (chat: { id: string }, send: typeof sent) => unknown }) => ({
    pending: false,
    run: (chat: { id: string }) => save(chat, sent),
  }),
}));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../native/sheet-header", () => ({ trailingHeaderOptions: () => ({}) }));
vi.mock("../ui/empty-state", () => ({ EmptyState: () => null }));

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function About({ id }: { id: string | undefined }) {
  return useTemporaryChat(id).about ?? null;
}
const show = (id?: string) => act(() => root.render(<About id={id} />));

it("임시 대화에서만 기억에 남지 않는다고 알린다", () => {
  noteSideChat({ id: "ordinary", temporaryUntil: null });
  for (const id of [undefined, "ordinary", "아직 모르는 대화"]) {
    show(id);
    expect(container.textContent).toBe("");
  }
  noteSideChat({ id: "temporary", temporaryUntil: "2026-12-25T00:00:00Z" });
  show("temporary");
  expect(container.textContent).toContain("This chat isn't added to memory.");
  expect(container.querySelector("button")!.title).toBe("Delete");
});

it("안내를 누르면 먼저 묻고, 삭제를 눌러야 지운다", () => {
  noteSideChat({ id: "temporary", temporaryUntil: "2026-12-25T00:00:00Z" });
  show("temporary");
  act(() => container.querySelector("button")!.click());
  const [title, about, buttons] = vi.mocked(Alert.alert).mock.lastCall!;
  expect([title, about]).toEqual(["Temporary chat", expect.stringContaining("can't be undone")]);
  const [cancel, remove] = buttons!;
  act(() => cancel!.onPress?.());
  expect(sent).not.toHaveBeenCalled();
  act(() => remove!.onPress?.());
  expect(sent).toHaveBeenCalledWith("threads/closeTemporaryChat", { sideThreadId: "temporary" });
});
