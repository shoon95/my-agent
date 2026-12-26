import type { useNavigationContainerRef } from "expo-router";
import type { NavigationState, PartialState } from "expo-router/react-navigation";
import { linkScreen } from "../settings/settings-sheet";

export type StackNavigation = Pick<
  ReturnType<typeof useNavigationContainerRef>,
  "dispatch" | "getRootState"
>;

// Screens a notification may replace. Settings is closed for a notification either way.
export const replaceableScreens = new Set(["index", "thread", "group-thread", "(settings)"]);

export function findChatStack(root: NavigationState | undefined): NavigationState | undefined {
  let state: NavigationState | PartialState<NavigationState> | undefined = root;
  // Expo Router wraps the app's stack in its own root navigator.
  while (state?.stale === false) {
    if (state.type === "stack" && state.routeNames.includes("thread")) return state;
    state = state.routes[state.index]?.state;
  }
}

/** 안드로이드의 알림과 홈 화면 위젯이 링크로 여는 화면. */
const linkedScreens = new Set(["thread", "group-thread", "today"]);

let navigation: StackNavigation | null = null;

/** 링크를 열 화면 묶음을 알려 둔다. 돌려준 함수를 부르면 거둔다. */
export function registerLinkNavigation(next: StackNavigation): () => void {
  navigation = next;
  return () => {
    if (navigation === next) navigation = null;
  };
}

/** 켜져 있는 앱에 온 링크를 대화 목록 위에 연다. 라우터에 맡기면 지금 화면과 이름이 다를 때마다 위에
 * 새로 쌓여서, 뒤로 가기를 여러 번 눌러야 목록이 나오고 앱이 점점 무거워진다. 같은 이름의 화면이
 * 있으면 그것을 다시 쓰고, 다른 대화는 닫고, 쓰던 화면은 남긴다. 목록이 없으면(로그인 전) 열지 않고
 * false를 돌려준다. */
export function openLinkedScreen(link: string): boolean {
  const name = linkScreen(link);
  const stack = linkedScreens.has(name) ? findChatStack(navigation?.getRootState()) : undefined;
  const open = stack?.routes.slice(0, stack.index + 1) ?? [];
  const inbox = open.find((route) => route.name === "index");
  if (!navigation || !stack || !inbox) return false;

  const shown = open.findLast((route) => route.name === name);
  const kept = open.filter((route) => route !== shown && !replaceableScreens.has(route.name));
  const query = link.split("#", 1)[0]?.split("?").slice(1).join("?");
  const params = Object.fromEntries(new URLSearchParams(query));
  const routes = [inbox, ...kept, { ...shown, name, params }];
  navigation.dispatch({
    type: "RESET",
    target: stack.key,
    payload: { ...stack, index: routes.length - 1, routes },
  });
  return true;
}
