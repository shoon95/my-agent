import type { useNavigationContainerRef } from "expo-router";
import type { NavigationState, PartialState } from "expo-router/react-navigation";
import { linkScreen } from "../settings/settings-sheet";

export type StackNavigation = Pick<
  ReturnType<typeof useNavigationContainerRef>,
  "dispatch" | "getRootState"
>;

export function findChatStack(root: NavigationState | undefined): NavigationState | undefined {
  let state: NavigationState | PartialState<NavigationState> | undefined = root;
  // Expo Router wraps the app's stack in its own root navigator.
  while (state?.stale === false) {
    if (state.type === "stack" && state.routeNames.includes("thread")) return state;
    state = state.routes[state.index]?.state;
  }
}

/** 안드로이드의 알림과 홈 화면 위젯이 링크로 여는 화면. 링크의 이름과 화면 묶음 안의 이름이다. */
const linkedScreens = new Map([
  ["thread", "thread"],
  ["group-thread", "group-thread"],
  ["today", "today"],
  ["pending-approvals", "pending-approvals/index"],
]);
const linkedNames = new Set(linkedScreens.values());
const chats = new Set(["thread", "group-thread"]);

/** '오늘'은 연결이나 미니앱 탭으로 바꾸면 적던 글이 사라져서, 그 탭들을 서로 다른 화면으로 본다. */
function screenId({ name, params }: { name: string; params?: object | undefined }): string {
  const section = name === "today" && params && "section" in params ? params.section : undefined;
  return section === "connections" || section === "miniapps" ? `${name}/${section}` : name;
}

let navigation: StackNavigation | null = null;

/** 링크를 열 화면 묶음을 알려 둔다. 돌려준 함수를 부르면 거둔다. */
export function registerLinkNavigation(next: StackNavigation): () => void {
  navigation = next;
  return () => {
    if (navigation === next) navigation = null;
  };
}

/** 켜져 있는 앱에 온 링크를 연다. 라우터에 맡기면 지금 화면과 이름이 다를 때마다 위에 새로 쌓여서, 뒤로
 * 가기를 여러 번 눌러야 목록이 나오고 앱이 점점 무거워진다. 목록과 사용자가 스스로 연 화면은 차례까지
 * 그대로 두고, 그 위에 열려 있던 대화와 설정만 닫는다. 이런 화면의 링크가 아니면 false를 돌려준다. */
export function openLinkedScreen(link: string): boolean {
  const name = linkedScreens.get(linkScreen(link));
  const stack = findChatStack(navigation?.getRootState());
  if (!navigation || !stack || !name || !stack.routeNames.includes(name)) return false;
  const open = stack.routes
    .slice(0, stack.index + 1)
    .filter((route) => route.name !== "(settings)");

  const query = link.split("#", 1)[0]?.split("?").slice(1).join("?");
  const target = { name, params: Object.fromEntries(new URLSearchParams(query)) };
  const own = open.findLastIndex((route) => !linkedNames.has(route.name)) + 1;
  // 설정에서 시작한 앱처럼 밑에 아무것도 없으면 목록을 둔다.
  const base = own ? open.slice(0, own) : [{ name: "index" }];
  // 대화는 맨 위에 있을 때만 다시 쓴다. '오늘'과 승인 목록은 하나씩만 남긴다.
  const linked = open.slice(own).filter((route, index, all) => {
    const above = all.slice(index + 1);
    if (chats.has(route.name)) return !above.length;
    return !above.some((other) => screenId(other) === screenId(route));
  });
  const at = linked.findIndex((route) => screenId(route) === screenId(target));
  const kept = linked.slice(0, at < 0 ? undefined : at).filter((route) => !chats.has(route.name));
  const routes = [...base, ...kept, { ...linked[at], ...target }];
  navigation.dispatch({
    type: "RESET",
    target: stack.key,
    payload: { ...stack, index: routes.length - 1, routes },
  });
  return true;
}
