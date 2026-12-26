import type { StackNavigationState } from "expo-router/build/react-navigation/routers/StackRouter";
import { StackRouter } from "expo-router/build/react-navigation/routers/StackRouter";
import type { ParamListBase } from "expo-router/build/react-navigation/routers/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirectSystemPath } from "../../app/+native-intent";
import type { StackNavigation } from "./linked-screens";
import { registerLinkNavigation } from "./linked-screens";

vi.mock("../composer/incoming-share", () => ({ receiveIncomingShare: vi.fn() }));

// 앱이 쓰는 라우터의 실제 계산이다. 화면만 그리지 않는다.
const router = StackRouter({ initialRouteName: "index" });
const config = {
  routeNames: ["index", "thread", "group-thread", "today", "(settings)", "new-bot", "sign-in"],
  routeParamList: {},
  routeGetIdList: {},
};
type Action = Parameters<typeof router.getStateForAction>[1];

let stack: StackNavigationState<ParamListBase>;
let unregister: () => void;

function openScreens(...names: string[]) {
  stack = {
    stale: false,
    type: "stack",
    key: "app-stack",
    routeNames: config.routeNames,
    index: names.length - 1,
    routeKeySeq: names.length,
    routes: names.map((name, index) => ({ name, key: `${name}-${index}`, params: {} })),
  };
}

function dispatch(action: Action) {
  const result = router.getStateForAction(stack, action, config);
  if (!result || typeof result === "string") throw new Error("라우터가 받지 않는 동작이다");
  stack = result.state;
}

/** 켜져 있는 앱에 링크가 온다. 앱이 열지 않은 링크는 Expo Router가 하듯이 연다. */
function arrive(link: string) {
  const rest = redirectSystemPath({ path: link, initial: false });
  if (!rest) return;
  const url = new URL(rest);
  dispatch({
    type: "NAVIGATE",
    payload: { name: url.hostname, params: Object.fromEntries(url.searchParams) },
  });
}

const screens = () => stack.routes.map((route) => route.name);
const top = () => stack.routes[stack.index];

const bot = (id: string) => `rakazo://thread?botId=${id}&name=%EA%B0%80%EC%83%81&spaceId=space-1`;
const group = (id: string) => `rakazo://group-thread?groupId=${id}&spaceId=space-1`;
const today = "shoonagent://today";

beforeEach(() => {
  openScreens("index");
  unregister = registerLinkNavigation({
    getRootState: () => ({
      stale: false,
      type: "stack",
      key: "expo-root",
      index: 0,
      routeKeySeq: 1,
      routeNames: ["__root"],
      routes: [{ name: "__root", key: "root", state: stack }],
    }),
    dispatch: dispatch as StackNavigation["dispatch"],
  });
});
afterEach(() => unregister());

describe("켜져 있는 앱에서 알림을 누름", () => {
  it("종류가 다른 알림을 번갈아 열 번씩 눌러도 화면이 쌓이지 않는다", () => {
    for (let day = 0; day < 10; day++) {
      arrive(today);
      arrive(bot(`bot-${day}`));
      arrive(group(`group-${day}`));
    }
    expect(screens()).toEqual(["index", "today", "group-thread"]);
    expect(top()?.params).toEqual({ groupId: "group-9", spaceId: "space-1" });
    arrive(today);
    expect(screens()).toEqual(["index", "today"]);
  });

  it("그룹 대화를 보다가 1:1 알림을 누르면 뒤로 갔을 때 목록이 나온다", () => {
    openScreens("index", "group-thread");
    arrive(bot("bot-1"));
    dispatch({ type: "GO_BACK" });
    expect(screens()).toEqual(["index"]);
  });

  it("같은 종류의 화면은 새로 만들지 않고 다시 쓴다", () => {
    openScreens("index", "thread");
    arrive(bot("bot-2"));
    expect(top()).toMatchObject({
      key: "thread-1",
      params: { botId: "bot-2", name: "가상", spaceId: "space-1" },
    });
    arrive(`${today}?section=connections`);
    const shown = top()?.key;
    arrive(today);
    expect(top()).toMatchObject({ name: "today", key: shown, params: {} });
  });

  it("쓰던 화면은 밑에 남기고 설정은 닫는다", () => {
    openScreens("index", "thread", "new-bot", "(settings)");
    arrive(group("group-1"));
    expect(screens()).toEqual(["index", "new-bot", "group-thread"]);
  });

  it("홈 화면 위젯의 표시를 잃지 않는다", () => {
    arrive(`${bot("bot-1")}&widget=1`);
    expect(top()?.params).toMatchObject({ botId: "bot-1", widget: "1" });
    expect(top()?.params).toHaveProperty("widgetOpen");
  });
});

describe("라우터에 맡기는 링크", () => {
  it("꺼져 있던 앱을 여는 링크", () => {
    expect(redirectSystemPath({ path: bot("bot-1"), initial: true })).toBe(bot("bot-1"));
    expect(screens()).toEqual(["index"]);
  });

  it("대화 목록이 없을 때(로그인 전)", () => {
    openScreens("sign-in");
    arrive(bot("bot-1"));
    expect(screens()).toEqual(["sign-in", "thread"]);
  });

  it("앱이 아직 준비되지 않았을 때와 다른 화면의 링크", () => {
    expect(redirectSystemPath({ path: "rakazo://new-bot", initial: false })).toBe(
      "rakazo://new-bot",
    );
    unregister();
    expect(redirectSystemPath({ path: today, initial: false })).toBe(today);
  });
});
