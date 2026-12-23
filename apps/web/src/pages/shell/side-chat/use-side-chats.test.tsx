// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Bot, PendingApproval } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { rightPanelStorageKey } from "../right-panel-state";
import { useSideChats } from "./use-side-chats";

type Args = Parameters<typeof useSideChats>;

it("opens an approval's chat, with the side chat it waits in beside it", async () => {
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
  await act(async () => root.unmount());
});
