import type { SpaceBot, SpaceGroup } from "@rakazo/contracts";
import type { Href } from "expo-router";
import { captureApiRequestContext, rpc, selectedSpaceId } from "../../api/api";
import type { MobileBot, MobileBotSection, MobileGroup, MobileSpace } from "../../api/mobile-types";
import { applyUnreadOverrides } from "../inbox-swipe";

export type OrganizeChat = MobileBot | MobileGroup | SpaceBot | SpaceGroup;
export type OrganizeTarget = {
  kind: "bot" | "group";
  id: string;
  spaceId?: string;
  chat: OrganizeChat;
  sections: MobileBotSection[];
};
type ChatLists = { bots: OrganizeChat[]; groups: OrganizeChat[]; botSections: MobileBotSection[] };

/**
 * Finds a chat to organize in its own space: the current inbox or a cached space first, otherwise
 * that space's list. `isCurrent` reports whether the press that asked is still the newest.
 * Throws when the fallback request fails.
 */
export async function findOrganizeTarget(
  kind: "bot" | "group",
  chat: OrganizeChat,
  inbox: { currentSpaceId?: string; current: ChatLists; spaces: MobileSpace[] },
  isCurrent: () => boolean,
): Promise<OrganizeTarget | null> {
  const spaceId = chat.spaceId ?? inbox.currentSpaceId;
  let space: ChatLists | undefined =
    spaceId === inbox.currentSpaceId
      ? inbox.current
      : inbox.spaces.find((space) => space.id === spaceId);
  let target = (kind === "bot" ? space?.bots : space?.groups)?.find((item) => item.id === chat.id);
  if (!target && spaceId) {
    // Independent of inbox polling: only a newer organize press supersedes this request.
    const context = await captureApiRequestContext();
    const navigation = await rpc("spaces/list", undefined, {
      requestContext: { ...context, headers: { ...context.headers, "x-rakazo-space-id": spaceId } },
      skipSpaceAuthRecovery: true,
    });
    if (navigation.current.id !== spaceId) return null;
    space = navigation.current;
    target = (kind === "bot" ? space.bots : space.groups).find((item) => item.id === chat.id);
  }
  if (!space || !target || !isCurrent()) return null;
  return { kind, id: chat.id, spaceId, chat: target, sections: space.botSections };
}

/** 메뉴에 보일 대화. 저장이 끝나기 전에도 목록에 보이는 읽음 표시를 따른다. */
export function organizedChat(
  target: OrganizeTarget,
  space: { bots: OrganizeTarget["chat"][]; groups: OrganizeTarget["chat"][] } | undefined,
  unreadOverrides: ReadonlyMap<string, boolean>,
) {
  const chats = target.kind === "bot" ? space?.bots : space?.groups;
  const chat = chats?.find(({ id }) => id === target.id) ?? target.chat;
  return applyUnreadOverrides(target.kind, [chat], unreadOverrides)[0];
}

/**
 * 대화의 설정을 연다. 목록 옆에 쌓인 화면들은 지금 공간의 것이라, 다른 공간의 설정을 열 때는 곁가지
 * 대화 아래의 본 대화까지 모두 닫는다. 남겨 두면 돌아왔을 때 엉뚱한 공간으로 요청한다.
 */
export function openChatSettings(
  router: { canDismiss: () => boolean; dismissAll: () => void; push: (href: Href) => void },
  href: Href,
  leavesOpenChats: boolean,
) {
  if (leavesOpenChats && router.canDismiss()) router.dismissAll();
  router.push(href);
}

/**
 * `spaceId`로 옮기면 옆에 열린 대화의 공간을 떠나는지. 열린 대화의 공간은 목록보다 먼저 바뀌므로 실제로
 * 고른 공간을 본다. 공간을 옮기기 전에 불러야 한다.
 */
export function leavesOpenChats(spaceId: string | undefined, listSpaceId: string | undefined) {
  return spaceId !== (selectedSpaceId() ?? listSpaceId);
}
