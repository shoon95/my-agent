import { beforeEach, describe, expect, it, vi } from "vitest";
import { rpc, selectedSpaceId } from "../../api/api";
import type { MobileSpace } from "../../api/mobile-types";
import { shownChats, unreadOverrideKey } from "../inbox-swipe";
import {
  findOrganizeTarget,
  leavesOpenChats,
  openChatSettings,
  organizedChat,
} from "./organize-target";

vi.mock("../../api/api", () => ({
  captureApiRequestContext: vi.fn(async () => ({ headers: { authorization: "Bearer fake" } })),
  rpc: vi.fn(),
  selectedSpaceId: vi.fn(() => null),
}));

const chat = { id: "bot-other", spaceId: "space-other" };
const space = {
  id: chat.spaceId,
  bots: [chat],
  groups: [],
  botSections: [],
} as never as MobileSpace;
const current = { bots: [], groups: [], botSections: [] };

beforeEach(() => {
  vi.mocked(rpc).mockReset();
  vi.mocked(rpc).mockResolvedValue({ current: space } as never);
});

describe("cross-space organize", () => {
  it("opens from the other space's cached data without a request", async () => {
    const target = await findOrganizeTarget(
      "bot",
      chat as never,
      { currentSpaceId: "space-current", current, spaces: [space] },
      () => true,
    );
    expect(target).toEqual({
      kind: "bot",
      id: chat.id,
      spaceId: chat.spaceId,
      chat,
      sections: [],
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("finds a chat in the current inbox", async () => {
    const own = { id: "bot-own" };
    const sections = [{ id: "s1", name: "Work" }];
    const target = await findOrganizeTarget(
      "bot",
      own as never,
      {
        currentSpaceId: "space-current",
        current: { bots: [own as never], groups: [], botSections: sections as never },
        spaces: [],
      },
      () => true,
    );
    expect(target).toMatchObject({ spaceId: "space-current", chat: own, sections });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("fetches missing data in the target space independently of inbox polling", async () => {
    const target = await findOrganizeTarget(
      "bot",
      chat as never,
      { currentSpaceId: "space-current", current, spaces: [] },
      () => true,
    );
    expect(rpc).toHaveBeenCalledWith("spaces/list", undefined, {
      requestContext: {
        headers: { authorization: "Bearer fake", "x-rakazo-space-id": chat.spaceId },
      },
      skipSpaceAuthRecovery: true,
    });
    expect(target).toMatchObject({ chat });
  });

  it("ignores a fallback response after the organize target is closed", async () => {
    let finish!: (value: { current: MobileSpace }) => void;
    vi.mocked(rpc).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve as unknown as typeof finish;
        }),
    );
    let fresh = true;
    const pending = findOrganizeTarget(
      "bot",
      chat as never,
      { currentSpaceId: "space-current", current, spaces: [] },
      () => fresh,
    );
    await vi.waitFor(() => expect(rpc).toHaveBeenCalled());
    fresh = false;
    finish({ current: space });
    expect(await pending).toBeNull();
  });

  it("ignores a response for a different space", async () => {
    vi.mocked(rpc).mockResolvedValueOnce({
      current: { ...space, id: "space-third" },
    } as never);
    const target = await findOrganizeTarget(
      "bot",
      chat as never,
      { currentSpaceId: "space-current", current, spaces: [] },
      () => true,
    );
    expect(target).toBeNull();
  });

  it("lets a failed fallback request reach the caller", async () => {
    vi.mocked(rpc).mockRejectedValueOnce(new Error("offline"));
    await expect(
      findOrganizeTarget(
        "group",
        chat as never,
        { currentSpaceId: "space-current", current, spaces: [] },
        () => true,
      ),
    ).rejects.toThrow("offline");
  });
});

it("저장이 끝나기 전에도 메뉴는 목록에 보이는 읽음 표시를 따른다", () => {
  const target = { kind: "bot", id: "a", chat: { id: "a", unread: false }, sections: [] } as never;
  const listed = { bots: [{ id: "a", unread: false }], groups: [] } as never;
  expect(organizedChat(target, listed, new Map())?.unread).toBe(false);
  expect(
    organizedChat(target, listed, new Map([[unreadOverrideKey("bot", "a"), true]]))?.unread,
  ).toBe(true);
  expect(organizedChat(target, undefined, new Map())?.id).toBe("a");
});

it("다른 공간에서도 저장 전 읽음 표시가 목록과 메뉴에서 같다", () => {
  const other = { bots: [{ id: "b", unread: false }], groups: [] } as never as MobileSpace;
  const overrides = new Map([[unreadOverrideKey("bot", "b"), true]]);
  const target = { kind: "bot", id: "b", spaceId: "space-other", chat: other.bots[0] } as never;
  const [row] = shownChats("bot", other.bots, overrides, new Set());
  expect(row?.unread).toBe(true);
  expect(organizedChat(target, other, overrides)?.unread).toBe(row?.unread);
});

it("다른 공간의 설정은 쌓인 대화를 모두 닫고 연다", () => {
  const stack = ["/", "/thread", "/thread?side"];
  const router = {
    canDismiss: () => stack.length > 1,
    dismissAll: () => void stack.splice(1),
    push: (href: unknown) => void stack.push(href as string),
  };
  openChatSettings(router, "/bot-settings", false);
  expect(stack).toEqual(["/", "/thread", "/thread?side", "/bot-settings"]);
  openChatSettings(router, "/bot-settings", true);
  expect(stack).toEqual(["/", "/bot-settings"]);
});

it("목록이 아직 옛 공간이어도 실제로 고른 공간을 떠나는지 본다", () => {
  expect(leavesOpenChats("a", "a")).toBe(false);
  vi.mocked(selectedSpaceId).mockReturnValue("b");
  expect(leavesOpenChats("a", "a")).toBe(true);
  expect(leavesOpenChats("b", "a")).toBe(false);
});
