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

  const openSpaceChat = vi.fn();
  const openAlert = (alert: Parameters<typeof chats.openAlert>[0]) =>
    act(async () => chats.openAlert(alert, openSpaceChat));
  await openAlert({ botId: "bot-1", sideThreadId: "side-3", spaceId: "space-1" });
  expect(openPanelInChat).toHaveBeenLastCalledWith(key, "side-chat", expect.any(Function));
  expect(chats.panel({} as never)).toMatchObject({ sideThreadId: "side-3" });
  await openAlert({ botId: "bot-1", groupId: "group-1" });
  expect(navigate).toHaveBeenLastCalledWith("/app/g/group-1");
  expect(openSpaceChat).not.toHaveBeenCalled();
  await openAlert({ botId: "bot-2", sideThreadId: "side-4", spaceId: "space-2" });
  expect(openSpaceChat.mock.calls).toEqual([["space-2", "/app/bot-2"]]);
  expect(openPanelInChat).toHaveBeenCalledTimes(3);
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

it("임시 대화의 줄은 나눈 말 대신 언제까지인지 보이고, 누르면 임시 대화로 연다", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const list = vi.fn(async () => [
    { id: "side-1", messageId: "reply-1", question: "Which hotel?" },
    { id: "side-2", messageId: "reply-1", question: "", temporaryUntil: "2026-12-25T01:20:00Z" },
    { id: "side-3", messageId: "reply-1", question: "", temporaryUntil: "2026-12-25T01:20:30Z" },
    { id: "side-4", messageId: "reply-1", question: "", temporaryUntil: "2026-12-25T02:05:00Z" },
  ]);
  const setPanel = vi.fn();
  let chats!: ReturnType<typeof useSideChats>;
  function Chats(): ReactNode {
    chats = useSideChats(
      { threads: { sideChats: list } } as unknown as Args[0],
      "user-1",
      {
        activeSnapshot: { botId: "bot-1", threadId: "main-1" },
        transcript: { messages: [] },
      } as unknown as Args[2],
      { setPanel } as unknown as Args[3],
      [],
      "space-1",
      vi.fn(),
    );
    return chats.receipts.get("reply-1");
  }
  const container = document.createElement("div");
  const root = createQueryRoot(container);
  await act(async () => root.render(<Chats />));
  const rows = () => [...container.querySelectorAll("button")];
  await vi.waitFor(() => expect(rows()).toHaveLength(4));
  expect(list).toHaveBeenCalledWith({ botId: "bot-1", temporary: true });
  expect(rows().map((row) => row.textContent)).toEqual([
    "Side chatWhich hotel?›",
    // 같은 분에 연 것끼리만 초로 가른다.
    expect.stringMatching(/^Temporary chatuntil Dec 25, .*:20:00.*›$/),
    expect.stringMatching(/^Temporary chatuntil Dec 25, .*:20:30.*›$/),
    expect.stringMatching(/^Temporary chatuntil Dec 25, \d+:05\D*›$/),
  ]);
  await act(async () => rows()[3]!.click());
  expect(setPanel).toHaveBeenCalledWith("side-chat");
  expect(chats.panel({} as never)).toMatchObject({
    sideThreadId: "side-4",
    temporaryUntil: "2026-12-25T02:05:00Z",
  });
  await act(async () => root.unmount());
});
