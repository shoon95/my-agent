// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useThreadFocus } from "./thread-focus";

const mocks = vi.hoisted(() => ({
  visible: false,
  dismissThreadNotifications: vi.fn(async (_thread: unknown) => undefined),
  setOpenNotificationThread: vi.fn(async (_thread: unknown) => undefined),
}));

vi.mock("../platform/app-foreground", () => ({ isAppVisible: () => mocks.visible }));
vi.mock("../notifications/live-notifications", () => mocks);
vi.mock("../notifications/use-open-notification-thread", () => ({
  useOpenNotificationThread: () => undefined,
}));
vi.mock("../notifications/focus-prompt", () => ({
  cancelFocusPrompt: () => undefined,
  focusPromptThreadActive: () => undefined,
}));
vi.mock("../inbox/last-bot", () => ({ saveLastBotId: async () => undefined }));
vi.mock("../api/api", () => ({ selectedSpaceId: () => "space" }));

it("앱이 잠긴 동안 열린 대화의 알림은 지우지 않는다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const thread = {
    botId: "bot",
    readOnly: false,
    refreshMentionBots: async () => undefined,
    markReadIfVisible: () => undefined,
    speakFinishedReplyRef: { current: () => undefined },
  };
  function Thread({ threadId }: { threadId: string }) {
    useThreadFocus({ ...thread, notificationThreadId: threadId });
    return null;
  }
  await act(async () => root.render(<Thread threadId="locked" />));
  expect(mocks.dismissThreadNotifications).not.toHaveBeenCalled();
  expect(mocks.setOpenNotificationThread).not.toHaveBeenCalled();

  mocks.visible = true;
  await act(async () => root.render(<Thread threadId="open" />));
  expect(mocks.dismissThreadNotifications.mock.calls).toEqual([[{ threadId: "open" }]]);
  expect(mocks.setOpenNotificationThread.mock.calls).toEqual([
    [{ botId: "bot", threadId: "open" }],
  ]);
  await act(async () => root.unmount());
});
