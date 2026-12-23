// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Bot, PendingApproval, RunActivityRow } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { spaceChanged } from "../../../lib/query/space-changes";
import { rightPanelStorageKey } from "../right-panel-state";
import { useSideChats } from "./use-side-chats";

type Args = Parameters<typeof useSideChats>;

it("opens an approval's or a run's chat, with the side chat it is in beside it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const navigate = vi.fn();
  const openPanelInChat = vi.fn((_key: string, _panel: string, open: () => void) => open());
  const view = { activeSnapshot: { botId: "bot-1", threadId: "main-1" } };
  let chats!: ReturnType<typeof useSideChats>;
  function Chats(): ReactNode {
    chats = useSideChats(
      { threads: { sideChats: async () => [] } } as unknown as Args[0],
      "user-1",
      { ...view, transcript: { messages: [] } } as unknown as Args[2],
      { setPanel: vi.fn(), openPanelInChat } as unknown as Args[3],
      [{ id: "bot-1", threadId: "main-1" } as Bot],
      "space-1",
      navigate,
    );
    return null;
  }
  const root = createQueryRoot(document.createElement("div"));
  await act(async () => root.render(<Chats />));
  const approval = (chat: object) =>
    ({ bot: { id: "bot-1" }, chat, message: { id: "card-1" } }) as PendingApproval;

  await act(async () => chats.openApproval(approval({ kind: "bot" })));
  expect(navigate.mock.calls).toEqual([["/app/bot-1?m=card-1"]]);
  expect(openPanelInChat).not.toHaveBeenCalled();

  await act(async () => chats.openApproval(approval({ kind: "bot", sideThreadId: "side-1" })));
  const key = rightPanelStorageKey("user-1", "space-1", "bot", "bot-1");
  expect(openPanelInChat).toHaveBeenCalledWith(key, "side-chat", expect.any(Function));
  expect(navigate).toHaveBeenLastCalledWith("/app/bot-1");
  expect(chats.panel({} as never)).toMatchObject({ sideThreadId: "side-1" });

  const openRun = (run: object) => act(async () => chats.openRun(run as RunActivityRow));
  await openRun({ botId: "bot-1", groupId: "group-1", waitingMessageId: "card-1" });
  expect(navigate).toHaveBeenLastCalledWith("/app/g/group-1?m=card-1");
  await openRun({ botId: "bot-1", groupId: null, waitingMessageId: "card-1" });
  expect(navigate).toHaveBeenLastCalledWith("/app/bot-1?m=card-1");
  await openRun({ botId: "bot-1", groupId: null });
  expect(navigate).toHaveBeenLastCalledWith("/app/bot-1");
  expect(openPanelInChat).toHaveBeenCalledTimes(1);

  // 카드는 본 대화에 없어서, 본 대화에서 그 메시지로 가려고 하지 않는다.
  const beside = { botId: "bot-1", groupId: null, sideThreadId: "side-2" };
  await openRun({ ...beside, waitingMessageId: "card-2" });
  expect(openPanelInChat).toHaveBeenLastCalledWith(key, "side-chat", expect.any(Function));
  expect(navigate).toHaveBeenLastCalledWith("/app/bot-1");
  expect(chats.panel({} as never)).toMatchObject({ sideThreadId: "side-2" });
  await act(async () => root.unmount());
});

it("reads the side chats again when another device changes them, and when the main chat changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const row = (id: string) => ({ id, messageId: "reply-1", question: id });
  const list = vi.fn(async () => [row("side-1")]);
  let chats!: ReturnType<typeof useSideChats>;
  function Chats({ threadId }: { threadId: string }): ReactNode {
    chats = useSideChats(
      { threads: { sideChats: list } } as unknown as Args[0],
      "user-1",
      {
        activeSnapshot: { botId: "bot-1", threadId },
        transcript: { messages: [] },
      } as unknown as Args[2],
      {} as Args[3],
      [],
      "space-1",
      vi.fn(),
    );
    return null;
  }
  const root = createQueryRoot(document.createElement("div"));
  const shown = () => chats.receipts.get("reply-1")?.length ?? 0;
  await act(async () => root.render(<Chats threadId="shared" />));
  await vi.waitFor(() => expect(shown()).toBe(1));

  list.mockResolvedValue([row("side-1"), row("side-2")]);
  await act(async () => spaceChanged("sideChats", root.queryClient));
  await vi.waitFor(() => expect(shown()).toBe(2));

  // A bot moved between its shared and private chat shows that chat's own side chats.
  list.mockResolvedValue([]);
  await act(async () => root.render(<Chats threadId="private" />));
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  expect(shown()).toBe(0);
  await act(async () => root.unmount());
});
