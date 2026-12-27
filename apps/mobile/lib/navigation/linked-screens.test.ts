import { existsSync } from "node:fs";
import { setParams } from "expo-router/build/react-navigation/routers/CommonActions";
import type { StackNavigationState } from "expo-router/build/react-navigation/routers/StackRouter";
import { StackRouter } from "expo-router/build/react-navigation/routers/StackRouter";
import type { ParamListBase } from "expo-router/build/react-navigation/routers/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirectSystemPath } from "../../app/+native-intent";
import type { StackNavigation } from "./linked-screens";
import { pinnedScreens, registerLinkNavigation } from "./linked-screens";

vi.mock("../composer/incoming-share", () => ({ receiveIncomingShare: vi.fn() }));

// 앱이 쓰는 라우터의 실제 계산이다. 화면만 그리지 않는다.
const router = StackRouter({ initialRouteName: "index" });
const config = {
  routeNames: [
    ...["index", "thread", "group-thread", "today", "pending-approvals/index"],
    ...["(settings)", "bot-settings", "new-bot", "sign-in"],
  ],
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

/** 켜져 있는 앱에 링크가 온다. 앱이 열지 않은 링크는 라우터가 연다. */
function arrive(link: string) {
  const rest = redirectSystemPath({ path: link, initial: false });
  if (rest) routerOpens(rest);
}

/** Expo Router가 링크를 여는 방법이다. 고치기 전에는 모든 링크를 이렇게 열었다. */
function routerOpens(link: string) {
  const url = new URL(link);
  const name = config.routeNames.find((route) => route.replace("/index", "") === url.hostname);
  dispatch({
    type: "NAVIGATE",
    payload: { name: name ?? url.hostname, params: Object.fromEntries(url.searchParams) },
  });
}

/** '오늘' 화면은 그대로 두고 보이는 것만 바꾼다. */
const pressTab = (section: string) => dispatch(setParams({ section }));

const screens = () => stack.routes.map((route) => route.name);
const keys = () => stack.routes.map((route) => route.key);
const top = () => stack.routes[stack.index];

const bot = (id: string) => `rakazo://thread?botId=${id}&name=%EA%B0%80%EC%83%81&spaceId=space-1`;
const group = (id: string) => `rakazo://group-thread?groupId=${id}&spaceId=space-1`;
const today = "shoonagent://today";
const connections = `${today}?section=connections`;
const approvals = "rakazo://pending-approvals";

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
afterEach(() => {
  unregister();
  pinnedScreens.clear();
});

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

  it("어떤 차례로 눌러도 대화는 맨 위에 하나뿐이고, 다른 화면은 하나도 닫히지 않는다", () => {
    const isChat = (route: { name: string }) => /thread$/.test(route.name);
    const links = [today, bot("bot-1"), connections, group("group-1"), approvals, bot("bot-2")];
    for (const first of links) {
      openScreens("index", "new-bot");
      for (const second of links) {
        for (const link of [first, second]) {
          const kept = stack.routes.filter((route) => !isChat(route)).map((route) => route.key);
          arrive(link);
          expect(stack.routes.slice(0, -1).filter(isChat)).toEqual([]);
          expect(keys().slice(0, kept.length)).toEqual(kept);
        }
      }
    }
  });

  it("그룹 대화를 보다가 1:1 알림을 누르면 뒤로 갔을 때 목록이 나온다", () => {
    openScreens("index", "group-thread");
    arrive(bot("bot-1"));
    dispatch({ type: "GO_BACK" });
    expect(screens()).toEqual(["index"]);
  });

  it("보던 대화와 같은 종류면 새로 만들지 않고 다시 쓴다", () => {
    openScreens("index", "thread");
    arrive(bot("bot-2"));
    expect(top()).toMatchObject({
      key: "thread-1",
      params: { botId: "bot-2", name: "가상", spaceId: "space-1" },
    });
  });

  it("적던 글이 없으면 '오늘'과 연결 끊김을 열 번씩 번갈아 눌러도 화면 하나를 다시 쓴다", () => {
    arrive(today);
    const opened = keys();
    for (let day = 0; day < 10; day++) {
      for (const link of [connections, today]) arrive(link);
      expect(keys()).toEqual(opened);
    }
  });

  it("목표를 적다가 '오늘'과 연결 끊김을 열 번씩 번갈아 눌러도 적던 화면이 그대로 있다", () => {
    arrive(today);
    pressTab("goals");
    const writing = top();
    pinnedScreens.add(writing?.key ?? "");
    for (let day = 0; day < 10; day++) {
      for (const link of [connections, today]) {
        arrive(link);
        expect(stack.routes[1]).toEqual(writing);
      }
    }
    // 늘어나는 것은 적던 화면 위에 새로 연 '오늘' 하나뿐이다.
    expect(screens()).toEqual(["index", "today", "today"]);
  });

  it("연결 화면에서 전달할 일정을 고르다가 대화를 거쳐 '오늘'을 열어도 고르던 화면이 남는다", () => {
    arrive(connections);
    const choosing = top();
    arrive(bot("bot-1"));
    arrive(today);
    expect(screens()).toEqual(["index", "today", "today"]);
    expect(stack.routes[1]).toEqual(choosing);
  });

  it("'오늘'의 기억에 적다가 '오늘' 알림을 눌러도 적던 화면이 남는다", () => {
    arrive(`${today}?section=memory`);
    const writing = top();
    pinnedScreens.add(writing?.key ?? "");
    arrive(today);
    expect(screens()).toEqual(["index", "today", "today"]);
    expect(stack.routes[1]).toEqual(writing);
  });

  it("서비스 화면에서 글을 적다가 연결 끊김 알림을 눌러도 적던 화면이 남는다", () => {
    arrive(`${connections}&service=phone`);
    const typing = top();
    pinnedScreens.add(typing!.key);
    arrive(connections);
    expect(stack.routes[1]).toEqual(typing);
    expect(screens()).toEqual(["index", "today", "today"]);
  });

  it("어떤 차례로 눌러도 고치기 전보다 더 쌓이거나 더 잃지 않는다", () => {
    const links = [today, connections, approvals, bot("bot-1"), group("group-1")];
    const orders = (length: number): string[][] =>
      length ? links.flatMap((link) => orders(length - 1).map((rest) => [link, ...rest])) : [[]];
    // 화면의 key와 탭이 그대로면 거기서 적거나 고르던 것도 남아 있다.
    const contents = () => stack.routes.map(({ key, params }) => key + JSON.stringify(params));
    for (const first of [...orders(1), ...orders(2)]) {
      for (const then of orders(3)) {
        const order = [...first, "|", ...then].join(" ");
        openScreens("index");
        pinnedScreens.clear();
        first.forEach(arrive);
        // 이 화면에서 무언가 고르고 있었다. 대화는 닫으니 뺀다.
        const start = stack;
        const using = /thread$/.test(top()?.name ?? "") ? "index-0{}" : (contents().at(-1) ?? "");
        then.forEach(arrive);
        const now = contents();
        stack = start;
        then.forEach(routerOpens);
        if (contents().includes(using)) expect(now, order).toContain(using);
        openScreens("index");
        [...first, ...then].forEach(routerOpens);
        expect(now.length, order).toBeLessThanOrEqual(stack.routes.length);
      }
    }
  });

  it("승인 목록에서 메일을 고치다가 대화 알림을 눌러도, 위젯으로 돌아오면 고치던 화면이 나온다", () => {
    openScreens("index", "pending-approvals/index");
    const writing = top()?.key;
    arrive(bot("bot-1"));
    arrive(group("group-1"));
    expect(keys()[1]).toBe(writing);
    arrive(approvals);
    expect(keys()).toEqual(["index-0", writing]);
  });

  it("목표를 적다가 대화를 거쳐 '오늘' 알림을 눌러도 적던 화면이 밑에 남는다", () => {
    arrive(today);
    pressTab("goals");
    pinnedScreens.add(top()?.key ?? "");
    const opened = keys();
    arrive(bot("bot-1"));
    arrive(today);
    expect(keys().slice(0, 2)).toEqual(opened);
    expect(screens()).toEqual(["index", "today", "today"]);
  });

  it("대화 위에서 '오늘'에 글을 적다가 다른 대화 알림을 눌러도 '오늘'은 닫지 않는다", () => {
    openScreens("index", "thread", "today");
    const opened = keys();
    for (const link of [bot("bot-2"), group("group-1")]) arrive(link);
    expect(screens()).toEqual(["index", "thread", "today", "group-thread"]);
    expect(keys().slice(0, 3)).toEqual(opened);
  });

  it("스스로 연 화면이 있으면 그 밑의 대화까지 차례도 바꾸지 않고 그 위에 연다", () => {
    openScreens("index", "thread", "bot-settings");
    const opened = keys();
    for (let day = 0; day < 10; day++) {
      arrive(bot("bot-2"));
      arrive(group("group-1"));
      arrive(today);
    }
    expect(screens()).toEqual(["index", "thread", "bot-settings", "today"]);
    expect(keys().slice(0, 3)).toEqual(opened);
    arrive(bot("bot-2"));
    expect(new Set(keys()).size).toBe(5);
  });

  it("쓰던 화면 밑에 같은 화면이 있어도 꺼내 옮기지 않는다", () => {
    openScreens("index", "today", "new-bot");
    arrive(today);
    expect(screens()).toEqual(["index", "today", "new-bot", "today"]);
    expect(keys().slice(0, 3)).toEqual(["index-0", "today-1", "new-bot-2"]);
  });

  it("설정은 닫는다", () => {
    openScreens("index", "thread", "(settings)");
    arrive(group("group-1"));
    expect(screens()).toEqual(["index", "group-thread"]);
    // 설정에서 시작해 밑에 아무것도 없으면 목록을 둔다.
    openScreens("(settings)");
    arrive(group("group-1"));
    expect(screens()).toEqual(["index", "group-thread"]);
  });

  it("대화 목록이 없어도(로그인 화면) 쌓이지 않는다", () => {
    openScreens("sign-in");
    for (const link of [bot("bot-1"), today, bot("bot-2"), group("group-1")]) arrive(link);
    expect(screens()).toEqual(["sign-in", "today", "group-thread"]);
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

  it("화면 파일의 이름이 바뀌어 열 수 없을 때", () => {
    for (const name of ["thread", "group-thread", "today", "pending-approvals/index"]) {
      expect(existsSync(`${import.meta.dirname}/../../app/${name}.tsx`), name).toBe(true);
    }
    stack = { ...stack, routeNames: ["index", "thread"] };
    expect(redirectSystemPath({ path: today, initial: false })).toBe(today);
  });

  it("앱이 아직 준비되지 않았을 때와 다른 화면의 링크", () => {
    expect(redirectSystemPath({ path: "rakazo://new-bot", initial: false })).toBe(
      "rakazo://new-bot",
    );
    unregister();
    expect(redirectSystemPath({ path: today, initial: false })).toBe(today);
  });
});
