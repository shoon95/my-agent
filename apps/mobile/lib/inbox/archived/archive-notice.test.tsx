// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "../../api/api";
import { notifyInboxChanged } from "../inbox-changes";
import type { ArchiveNotice } from "./archive-notice";
import {
  ARCHIVE_NOTICE_MS,
  announceArchived,
  dismissArchiveNotice,
  useArchiveNotice,
} from "./archive-notice";
import { loadArchivedChats, notifyArchivedChatsChanged } from "./archived-chats";

const session = vi.hoisted(() => ({ generation: 1 }));
vi.mock("../../api/api", () => ({
  captureApiRequestContext: async (spaceId?: string) => ({
    apiBase: "",
    headers: { "x-rakazo-space-id": spaceId },
    sessionGeneration: 1,
  }),
  rpc: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../../api/session", () => ({ currentSessionGeneration: () => session.generation }));
vi.mock("../inbox-changes", () => ({ notifyInboxChanged: vi.fn() }));
vi.mock("./archived-chats", () => ({
  loadArchivedChats: vi.fn(),
  notifyArchivedChatsChanged: vi.fn(),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let notice: ArchiveNotice | null = null;
let unmount = () => {};
const announce = (...args: Parameters<typeof announceArchived>) =>
  act(async () => announceArchived(...args));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  session.generation = 1;
  vi.mocked(loadArchivedChats).mockResolvedValue({
    bots: [{ id: "a" }],
    groups: [{ id: "g", archivedAt: null, members: [{ botId: "a" }, { botId: "b" }] }],
    error: undefined,
  } as never);
  function Probe() {
    notice = useArchiveNotice();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  unmount = () => act(() => root.unmount());
});
afterEach(() => {
  act(() => dismissArchiveNotice());
  unmount();
  vi.useRealTimers();
});

it("tells which chat was archived and how many groups went with it, then goes away", async () => {
  await announce("bot", { id: "a", name: "여행" });
  expect(notice).toMatchObject({ name: "여행", groups: 1 });
  act(() => vi.advanceTimersByTime(ARCHIVE_NOTICE_MS));
  expect(notice).toBeNull();
});

it("restores the bot in its own space and reloads the lists", async () => {
  await announce("bot", { id: "a", name: "여행" }, "space-b");
  await act(async () => notice!.undo());
  expect(vi.mocked(rpc).mock.calls[0]).toMatchObject([
    "bots/restore",
    { botId: "a" },
    { requestContext: { headers: { "x-rakazo-space-id": "space-b" } } },
  ]);
  expect(notifyArchivedChatsChanged).toHaveBeenCalledOnce();
  expect(notifyInboxChanged).toHaveBeenCalledOnce();
  expect(notice).toBeNull();
});

it("restores a group without counting others", async () => {
  await announce("group", { id: "g", name: "가족" });
  expect(notice).toMatchObject({ groups: 0 });
  expect(loadArchivedChats).not.toHaveBeenCalled();
  await act(async () => notice!.undo());
  expect(vi.mocked(rpc).mock.calls[0]!.slice(0, 2)).toEqual(["groups/restore", { groupId: "g" }]);
});

it("drops the notice of an account that has since signed out", async () => {
  session.generation = 2;
  await announce("bot", { id: "a", name: "여행" });
  expect(notice).toBeNull();
});

it("keeps only the latest archive's notice", async () => {
  await act(async () => {
    const first = announceArchived("bot", { id: "a", name: "먼저" });
    await Promise.all([first, announceArchived("group", { id: "g", name: "나중" })]);
  });
  expect(notice?.name).toBe("나중");
});
