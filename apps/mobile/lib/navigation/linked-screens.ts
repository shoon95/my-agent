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
const chats = new Set(["thread", "group-thread"]);

/** '오늘' 화면의 탭이나 "더 보기"에서 연 것. 오늘과 목표는 한 부품이 그려서 서로 바꿔도 적던 글이 남고, 나머지는 사라진다. 연결은 서비스마다 다른 화면이다. */
function tabOf(params: { section?: unknown; service?: unknown } | undefined): unknown {
  const { section, service } = params ?? {};
  if (section === "connections" && service) return `connections/${service}`;
  return section === "today" || section === "goals" ? undefined : section;
}

/** 링크가 와도 탭을 바꾸지 않을 '오늘' 화면의 key. 적거나 고르던 것이 있을 수 있다. 화면이 닫히면 뺀다. */
export const pinnedScreens = new Set<string>();

let navigation: StackNavigation | null = null;

/** 링크를 열 화면 묶음을 알려 둔다. 돌려준 함수를 부르면 거둔다. */
export function registerLinkNavigation(next: StackNavigation): () => void {
  navigation = next;
  return () => {
    if (navigation === next) navigation = null;
  };
}

/** 켜져 있는 앱에 온 링크를 연다. 라우터에 맡기면 지금 화면과 이름이 다를 때마다 위에 새로 쌓여서, 뒤로
 * 가기를 여러 번 눌러야 목록이 나오고 앱이 점점 무거워진다. 아이폰(open-notification.ts)처럼 맨 위에
 * 열려 있던 대화와 설정만 닫고 연다. 대화에 쓰던 글은 따로 저장되지만, '오늘'이나 승인 목록 같은 다른
 * 화면에 적던 글은 화면과 함께 사라져서 닫지 않는다. 이런 화면의 링크가 아니면 false를 돌려준다. */
export function openLinkedScreen(link: string): boolean {
  const name = linkedScreens.get(linkScreen(link));
  const stack = findChatStack(navigation?.getRootState());
  if (!navigation || !stack || !name || !stack.routeNames.includes(name)) return false;
  const open = stack.routes
    .slice(0, stack.index + 1)
    .filter((route) => route.name !== "(settings)");

  const query = link.split("#", 1)[0]?.split("?").slice(1).join("?");
  const target = { name, params: Object.fromEntries(new URLSearchParams(query)) };
  const kept = open.slice(0, open.findLastIndex((route) => !chats.has(route.name)) + 1);
  // 바로 위에 이름이 같은 화면이 있으면 새로 만들지 않고 다시 쓴다. 다만 '오늘'은 탭이 바뀌면 적거나 고르던
  // 것이 사라진다. 대화 밑에 있던 '오늘'은 라우터에 맡겼으면 그대로 남았을 화면이라 탭을 바꾸지 않는다.
  const last = chats.has(name) ? open.at(-1) : kept.at(-1);
  if (last?.name === "today" && last !== open.at(-1)) pinnedScreens.add(last.key);
  const stays = last && pinnedScreens.has(last.key) && tabOf(last.params) !== tabOf(target.params);
  const reused = last?.name === name && !stays ? last : undefined;
  const under = kept.filter((route) => route !== reused);
  // 설정에서 시작한 앱처럼 밑에 아무것도 없으면 목록을 둔다.
  const routes = [...(under.length ? under : [{ name: "index" }]), { ...reused, ...target }];
  navigation.dispatch({
    type: "RESET",
    target: stack.key,
    payload: { ...stack, index: routes.length - 1, routes },
  });
  return true;
}
