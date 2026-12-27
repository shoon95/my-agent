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
  dropArchiveNoticeOf,
  holdArchiveNotice,
  useArchiveNotice,
} from "./archive-notice";
import { loadArchivedChats, notifyArchivedChatsChanged } from "./archived-chats";

const session = vi.hoisted(() => ({ generation: 1, listeners: new Set<() => void>() }));
vi.mock("../../api/api", () => ({
  captureApiRequestContext: async (spaceId?: string) => ({
    apiBase: "",
    headers: { "x-rakazo-space-id": spaceId },
    sessionGeneration: session.generation,
  }),
  rpc: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../../api/session", () => ({
  currentSessionGeneration: () => session.generation,
  subscribeSessionGeneration: (listener: () => void) => {
    session.listeners.add(listener);
    return () => session.listeners.delete(listener);
  },
}));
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
  await announce("bot", { id: "a", name: "여행" }, { session: 1 });
  expect(notice).toMatchObject({ name: "여행", groupIds: ["g"] });
  act(() => vi.advanceTimersByTime(ARCHIVE_NOTICE_MS));
  expect(notice).toBeNull();
});

it("restores the bot in its own space and reloads the lists", async () => {
  await announce("bot", { id: "a", name: "여행" }, { session: 1, spaceId: "space-b" });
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
  await announce("group", { id: "g", name: "가족" }, { session: 1 });
  expect(notice).toMatchObject({ groupIds: [] });
  expect(loadArchivedChats).not.toHaveBeenCalled();
  await act(async () => notice!.undo());
  expect(vi.mocked(rpc).mock.calls[0]!.slice(0, 2)).toEqual([
    "groups/restore",
    { groupId: "g", groupOnly: true },
  ]);
});

it("drops the notice of an account that has since signed out", async () => {
  session.generation = 2;
  await announce("bot", { id: "a", name: "여행" }, { session: 1 });
  expect(notice).toBeNull();
});

it("keeps only the latest archive's notice", async () => {
  await act(async () => {
    const first = announceArchived("bot", { id: "a", name: "먼저" }, { session: 1 });
    await Promise.all([
      first,
      announceArchived("group", { id: "g", name: "나중" }, { session: 1 }),
    ]);
  });
  expect(notice?.name).toBe("나중");
});

it("takes the notice down when the account changes", async () => {
  await announce("group", { id: "g", name: "가족" }, { session: 1 });
  expect(notice?.name).toBe("가족");
  session.generation = 2;
  act(() => {
    for (const listener of session.listeners) listener();
  });
  expect(notice).toBeNull();
});

it("still offers the second undo when the first is used while the second is being prepared", async () => {
  await announce("group", { id: "g", name: "먼저" }, { session: 1 });
  let finish = (_: never) => {};
  vi.mocked(loadArchivedChats).mockReturnValueOnce(
    new Promise<never>((resolve) => {
      finish = resolve;
    }),
  );
  const second = announceArchived("bot", { id: "a", name: "나중" }, { session: 1 });
  await act(async () => notice!.undo());
  await act(async () => {
    finish({ bots: [], groups: [], error: undefined } as never);
    await second;
  });
  expect(notice?.name).toBe("나중");
});

it("keeps the current account's notice when the previous account's archive answers late", async () => {
  session.generation = 2;
  let finish = (_: never) => {};
  vi.mocked(loadArchivedChats).mockReturnValueOnce(
    new Promise<never>((resolve) => {
      finish = resolve;
    }),
  );
  const current = announceArchived("bot", { id: "a", name: "지금" }, { session: 2 });
  await announce("group", { id: "g", name: "이전" }, { session: 1 });
  await act(async () => {
    finish({ bots: [], groups: [], error: undefined } as never);
    await current;
  });
  expect(notice?.name).toBe("지금");
});

it("hides a notice that arrives while a deletion is being asked about", async () => {
  let release = () => {};
  act(() => {
    release = holdArchiveNotice();
  });
  await announce("group", { id: "g", name: "가족" }, { session: 1 });
  expect(notice).toBeNull();
  act(() => {
    release();
    release();
  });
  expect(notice?.name).toBe("가족");
});

it("drops only the notice of a chat that was deleted", async () => {
  await announce("group", { id: "gone", name: "가족" }, { session: 1 });
  act(() => dropArchiveNoticeOf(["other"]));
  expect(notice?.name).toBe("가족");
  act(() => dropArchiveNoticeOf(["gone"]));
  expect(notice).toBeNull();
});

it("stops counting a group that was deleted, without staying longer", async () => {
  vi.mocked(loadArchivedChats).mockResolvedValue({
    bots: [{ id: "a" }],
    groups: [{ id: "g2", archivedAt: null, members: [{ botId: "a" }, { botId: "b" }] }],
    error: undefined,
  } as never);
  await announce("bot", { id: "a", name: "여행" }, { session: 1 });
  expect(notice?.groupIds).toEqual(["g2"]);
  act(() => vi.advanceTimersByTime(ARCHIVE_NOTICE_MS - 1));
  act(() => dropArchiveNoticeOf(["b", "g2"]));
  expect(notice?.groupIds).toEqual([]);
  act(() => vi.advanceTimersByTime(1));
  expect(notice).toBeNull();
});

it("does not show a notice still being prepared for a chat that was deleted", async () => {
  let finish = (_: never) => {};
  vi.mocked(loadArchivedChats).mockReturnValueOnce(
    new Promise<never>((resolve) => {
      finish = resolve;
    }),
  );
  const pending = announceArchived("bot", { id: "late", name: "여행" }, { session: 1 });
  await act(async () => {
    dropArchiveNoticeOf(["late"]);
    finish({ bots: [], groups: [], error: undefined } as never);
    await pending;
  });
  expect(notice).toBeNull();
});
