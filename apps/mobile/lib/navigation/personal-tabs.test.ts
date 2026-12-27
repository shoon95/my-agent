import { router } from "expo-router";
import { setParams } from "expo-router/build/react-navigation/routers/CommonActions";
import type { StackNavigationState } from "expo-router/build/react-navigation/routers/StackRouter";
import { StackActions, StackRouter } from "expo-router/build/react-navigation/routers/StackRouter";
import type { ParamListBase } from "expo-router/build/react-navigation/routers/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonalTab } from "./personal-tabs";
import { openPersonalTab } from "./personal-tabs";

const stackRouter = StackRouter({});
const config = { routeNames: ["index", "today", "moa"], routeParamList: {}, routeGetIdList: {} };
let stack: StackNavigationState<ParamListBase>;

/** Expo Router가 하듯이 주소를 화면 묶음 안의 이름으로 바꾼다. */
function screen(href: unknown): [name: string, params?: object] {
  if (typeof href === "string") return [href.slice(1) || "index"];
  const { pathname, params } = href as { pathname: string; params: object };
  return [pathname.slice(1), params];
}

function dispatch(action: Parameters<typeof stackRouter.getStateForAction>[1]) {
  const result = stackRouter.getStateForAction(stack, action, config);
  if (!result || typeof result === "string") throw new Error("라우터가 받지 않는 동작이다");
  stack = result.state;
}

/** 지금 보이는 화면의 탭. */
function current(): PersonalTab {
  const { name, params } = stack.routes[stack.index]!;
  if (name === "index") return "chats";
  if (name === "moa") return "meetings";
  return ((params as { section?: PersonalTab } | undefined)?.section ?? "today") as PersonalTab;
}
const press = (...tabs: PersonalTab[]) => {
  for (const tab of tabs) openPersonalTab(router, current(), tab);
};
const screens = () => stack.routes.map((route) => route.name);

beforeEach(() => {
  stack = {
    ...{ stale: false, type: "stack", key: "stack", index: 0, routeKeySeq: 1 },
    ...{ routeNames: config.routeNames, preloadedRoutes: [] },
    routes: [{ name: "index", key: "index-0" }],
  };
  vi.mocked(router.push).mockImplementation((href) => dispatch(StackActions.push(...screen(href))));
  vi.mocked(router.dismissTo).mockImplementation((href) =>
    dispatch(StackActions.popTo(...screen(href))),
  );
  vi.mocked(router.setParams).mockImplementation((params) => dispatch(setParams(params!)));
});

describe("비서 화면의 아래 탭", () => {
  it("'오늘'과 회의를 열 번 오가도 화면이 쌓이지 않는다", () => {
    press("today");
    for (let turn = 0; turn < 10; turn++) press("meetings", "today");
    expect(screens()).toEqual(["index", "today"]);
  });

  it("연결을 보다가 회의에 갔다 와도 보던 화면 그대로다", () => {
    press("today", "connections");
    expect(current()).toBe("connections");
    const watching = stack.routes[1];
    press("meetings", "connections");
    expect(stack.routes.slice(1)).toEqual([watching]);
  });

  it("회의에서 다른 탭을 눌러도 밑의 화면을 다시 쓴다", () => {
    press("today", "meetings", "connections");
    expect(screens()).toEqual(["index", "today"]);
    expect(current()).toBe("connections");
  });

  it("밑에 '오늘'이 없으면 회의 자리에 연다", () => {
    press("meetings", "connections");
    expect(screens()).toEqual(["index", "today"]);
    expect(current()).toBe("connections");
  });

  it("대화 탭은 어디서든 목록으로 돌아간다", () => {
    press("today", "meetings", "chats");
    expect(screens()).toEqual(["index"]);
  });

  it("보고 있는 탭을 다시 누르면 그대로다", () => {
    press("meetings", "meetings", "connections", "connections");
    expect(screens()).toEqual(["index", "today"]);
  });
});
