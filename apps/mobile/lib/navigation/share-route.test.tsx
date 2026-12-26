// @vitest-environment jsdom
import {
  PreventRemovalProvider,
  RemovalPreventionProvider,
  useRoutesWithRemovalPrevented,
} from "expo-router/build/global-state/removalPrevention";
import { NavigationContext } from "expo-router/build/react-navigation/core/NavigationContext";
import type { StackNavigationState } from "expo-router/build/react-navigation/routers/StackRouter";
import { StackRouter } from "expo-router/build/react-navigation/routers/StackRouter";
import type {
  NavigationAction,
  ParamListBase,
} from "expo-router/build/react-navigation/routers/types";
import type { ChangeEvent, ComponentProps, ReactNode } from "react";
import { act, createElement, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const releaseChoice = vi.fn();
  return {
    pending: { text: "https://example.com", files: [], arrivedAt: 0, generation: 1 } as unknown,
    cancel: vi.fn(),
    choose: vi.fn(() => releaseChoice),
    releaseChoice,
    breadcrumb: vi.fn(),
    report: vi.fn(),
    dropNextAction: false,
    protect: new Set<string>(),
    prevented: new Set<string>() as ReadonlySet<string>,
    listener: undefined as undefined | ((event: { data: { action: NavigationAction } }) => void),
    reportBlocked: undefined as undefined | ((action: NavigationAction) => void),
    main: undefined as undefined | { id: string; name: string; spaceId: string },
    alert: vi.fn(),
    sending: null as unknown,
    send: vi.fn(),
    stop: vi.fn(),
    renew: vi.fn(),
    changed: () => {},
    direct: {} as Parameters<typeof useShareSend>[0],
    window: { width: 390, height: 844 },
  };
});
const stackRouter = StackRouter({ initialRouteName: "index" });
const config = {
  routeNames: ["index", "note", "share", "thread", "sign-in", "pair", "(settings)", "new-group"],
  routeParamList: {},
  routeGetIdList: {},
};
let stack: StackNavigationState<ParamListBase>;
function shareOnStack(...under: string[]) {
  const names = [...under, "share"];
  stack = {
    stale: false,
    type: "stack",
    key: "app-stack",
    routeNames: config.routeNames,
    index: names.length - 1,
    routeKeySeq: names.length,
    routes: names.map((name) => ({ name, key: name })),
  };
}
// Dispatch reads the committed prevention registry, as the navigation reducer does.
// Disabling prevention schedules a React update; it cannot affect a same-tick dispatch.
const dispatch = (action: NavigationAction) => {
  if (state.dropNextAction) {
    state.dropNextAction = false;
    return;
  }
  const result = stackRouter.getStateForAction(
    stack,
    action as Parameters<typeof stackRouter.getStateForAction>[1],
    config,
  );
  if (!result || typeof result === "string") return;
  const removed = stack.routes.filter(
    (route) => !result.state.routes.some((next) => next.key === route.key),
  );
  if (removed.some((route) => state.protect.has(route.key))) return;
  if (removed.some((route) => state.prevented.has(route.key))) state.reportBlocked?.(action);
  else stack = result.state;
};
const navigation = {
  dispatch: (action: NavigationAction) => dispatch({ source: "share", ...action }),
  getState: () => stack,
  isFocused: () => stack.routes[stack.index]?.name === "share",
  addListener: (_type: string, listener: typeof state.listener) => {
    state.listener = listener;
    return () => {
      state.listener = undefined;
    };
  },
};
vi.mock("expo-router", async () => {
  const { usePreventRemove } = await import(
    "expo-router/build/react-navigation/core/usePreventRemove"
  );
  return {
    useIsFocused: () => navigation.isFocused(),
    useNavigation: () => navigation,
    usePreventRemove,
  };
});
vi.mock(
  "expo-router/react-navigation",
  () => import("expo-router/build/react-navigation/routers/StackRouter"),
);

function NavigationHarness() {
  state.prevented = useRoutesWithRemovalPrevented();
  const [blocked, setBlocked] = useState<NavigationAction>();
  state.reportBlocked = setBlocked;
  // Expo Router delivers removePrevented after the navigation report commits.
  useLayoutEffect(() => {
    if (blocked) state.listener?.({ data: { action: blocked } });
  }, [blocked]);
  return (
    <NavigationContext.Provider
      value={navigation as unknown as ComponentProps<typeof NavigationContext.Provider>["value"]}
    >
      <PreventRemovalProvider routeKey="share">
        <ShareRoute />
      </PreventRemovalProvider>
    </NavigationContext.Provider>
  );
}
vi.mock("../composer/incoming-share", () => ({
  getIncomingShare: () => state.pending,
  subscribeIncomingShare: (changed: () => void) => {
    state.changed = changed;
    return () => {};
  },
  cancelIncomingShare: state.cancel,
  chooseIncomingShareThread: state.choose,
  renewIncomingShare: state.renew,
}));
vi.mock("../bots/main-bot", () => ({ useMainBot: () => ({ main: state.main, spaces: {} }) }));
vi.mock("../thread/send/share-send", () => ({
  useShareSend: (direct: typeof state.direct) => {
    state.direct = direct;
    return { sending: state.sending, send: state.send, stop: state.stop };
  },
}));
vi.mock("../../components/bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({ label, onPress }: { label: string; onPress: () => void }) =>
    createElement("button", { type: "button", id: "send", onClick: onPress }, label),
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) =>
    createElement("div", null, children),
}));
vi.mock("../native/native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("../platform/monitoring", () => ({
  recordMobileShareAction: state.breadcrumb,
  reportMobileError: state.report,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock("react-native", () => ({
  Alert: { alert: state.alert },
  Platform: { OS: "ios" },
  useWindowDimensions: () => state.window,
  View: ({ children, style }: { children: ReactNode; style?: unknown }) => {
    const { flex, width } = Object.assign({}, ...[style].flat().filter(Boolean));
    return createElement("div", { "data-flex": flex, "data-width": width }, children);
  },
  Text: ({ children, numberOfLines }: { children: ReactNode; numberOfLines?: number }) =>
    createElement("span", { "data-lines": numberOfLines }, children),
  ScrollView: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  TextInput: ({ value, onChangeText }: { value: string; onChangeText: (text: string) => void }) =>
    createElement("input", {
      value,
      onChange: (event: ChangeEvent<HTMLInputElement>) => onChangeText(event.target.value),
    }),
  Image: () => null,
}));
vi.mock("../../components/native/glass-icon-button", () => ({
  GlassIconButton: ({ onPress }: { onPress: () => void }) =>
    createElement("button", { type: "button", onClick: onPress }, "Close"),
}));
vi.mock("../../components/native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../../app/index", () => ({
  HomeSession: ({
    onShareSelect,
    rightPane,
  }: {
    onShareSelect: (bot: { id: string; name: string }) => void;
    rightPane?: number;
  }) =>
    createElement(
      "button",
      {
        type: "button",
        "data-pane": rightPane,
        onClick: () => onShareSelect({ id: "example", name: "Bot" }),
      },
      "Chat",
    ),
}));

import ShareRoute from "../../app/share";
import { pairedSessionStack, pairingBlockedByEditor } from "../auth/auth-routing";
import type { useShareSend } from "../thread/send/share-send";
import { noteSideChat } from "../thread/side-chat-kind";

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
async function render() {
  root = createRoot(container);
  await act(async () =>
    root.render(createElement(RemovalPreventionProvider, null, createElement(NavigationHarness))),
  );
}
const routeNames = () => stack.routes.map((route) => route.name);
const click = (index: number) => container.querySelectorAll("button")[index]?.click();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  shareOnStack("index");
});
afterEach(async () => {
  await act(async () => root?.unmount());
  state.pending = { text: "https://example.com", files: [], arrivedAt: 0, generation: 1 };
  state.protect.clear();
  state.dropNextAction = false;
  state.main = undefined;
  state.sending = null;
  state.window = { width: 390, height: 844 };
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
describe("share route", () => {
  it.each([true, false])(
    "allows a warm pairing link only after Settings closes (keep edits: %s)",
    (keepEdits) => {
      dispatch({ type: "REPLACE", payload: { name: "(settings)" } });
      if (keepEdits) state.protect.add(stack.routes[stack.index]!.key);
      dispatch({ type: "GO_BACK" });
      dispatch({ type: "PUSH", payload: { name: "pair" } });
      expect(pairingBlockedByEditor(stack)).toBe(keepEdits);
      if (keepEdits) {
        dispatch({ type: "GO_BACK" });
        expect(routeNames()).toEqual(["index", "(settings)"]);
      } else {
        dispatch({ type: "RESET", payload: pairedSessionStack(stack, false) });
        expect(routeNames()).toEqual(["index"]);
      }
    },
  );

  it("keeps an unfinished group when a pairing link opens above it", () => {
    dispatch({ type: "REPLACE", payload: { name: "new-group" } });
    dispatch({ type: "PUSH", payload: { name: "pair" } });
    expect(pairingBlockedByEditor(stack)).toBe(true);
    dispatch({ type: "GO_BACK" });
    expect(routeNames()).toEqual(["index", "new-group"]);
  });

  it("preserves an open picker when a pairing link changes the session", async () => {
    await render();
    await act(async () => dispatch({ type: "PUSH", payload: { name: "pair" } }));
    expect(routeNames()).toEqual(["index", "share", "pair"]);
    await act(async () => dispatch({ type: "RESET", payload: pairedSessionStack(stack, true) }));
    expect(routeNames()).toEqual(["index", "share"]);
    expect(stack.routes[stack.index]?.key).toBe("share");
    expect(state.cancel).not.toHaveBeenCalled();
    await act(async () => click(0));
    expect(routeNames()).toEqual(["index"]);
  });

  it.each([false, true])("clears sign-in history after pairing (pending share: %s)", (pending) => {
    dispatch({ type: "REPLACE", payload: { name: "sign-in" } });
    dispatch({ type: "PUSH", payload: { name: "pair" } });
    expect(routeNames()).toEqual(["index", "sign-in", "pair"]);
    dispatch({ type: "RESET", payload: pairedSessionStack(stack, pending) });
    expect(routeNames()).toEqual(pending ? ["index", "share"] : ["index"]);
    expect(stack.index).toBe(stack.routes.length - 1);
  });

  it("returns safely to the inbox when the share is absent or expired", async () => {
    state.pending = null;
    shareOnStack();
    await render();
    expect(routeNames()).toEqual(["index"]);
  });
  it("closes the picker without removing the screen underneath", async () => {
    shareOnStack("index", "note");
    state.protect.add("note");
    await render();
    await act(async () => click(0));
    expect(state.cancel).toHaveBeenCalledOnce();
    expect(routeNames()).toEqual(["index", "note"]);
  });
  it("preserves the pending share while redirecting to sign-in", async () => {
    await render();
    expect(state.prevented.has("share")).toBe(true);
    await act(async () => dispatch({ type: "REPLACE", payload: { name: "sign-in" } }));
    expect(routeNames()).toEqual(["index", "sign-in"]);
    expect(state.prevented.has("share")).toBe(false);
    expect(state.cancel).not.toHaveBeenCalled();
  });
  it("cancels on native back or dismissal", async () => {
    await render();
    await act(async () => dispatch({ type: "GO_BACK" }));
    expect(state.cancel).toHaveBeenCalledOnce();
    expect(routeNames()).toEqual(["index"]);
  });
  it("opens the selected thread while preserving a protected screen and the share", async () => {
    shareOnStack("index", "note");
    state.protect.add("note");
    const share = {
      text: "",
      files: [{ uri: "file:///shared/example.png", name: "example.png", mimeType: "image/png" }],
      arrivedAt: 0,
      generation: 1,
    };
    state.pending = share;
    await render();
    await act(async () => click(1));
    expect(state.prevented.has("share")).toBe(false);
    expect(state.cancel).not.toHaveBeenCalled();
    expect(state.pending).toBe(share);
    expect(state.choose).toHaveBeenCalledExactlyOnceWith("example");
    expect(routeNames()).toEqual(["index", "note", "thread"]);
    expect(stack.routes.at(-1)?.params).toEqual({ botId: "example", name: "Bot" });
  });
  it("reports dropped navigation and lets the user close the picker", async () => {
    vi.useFakeTimers();
    state.dropNextAction = true;
    await render();
    await act(async () => click(1));
    expect(routeNames()).toEqual(["index", "share"]);
    expect(state.breadcrumb).toHaveBeenCalledWith("select");
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(state.releaseChoice).toHaveBeenCalledOnce();
    expect(state.report).toHaveBeenCalledExactlyOnceWith(expect.any(Error), "mobile.share", {
      screen: "share",
      action: "select",
    });
    await act(async () => click(0));
    expect(routeNames()).toEqual(["index"]);
  });
  it("keeps the choice when navigation succeeded and the picker is still mounted", async () => {
    vi.useFakeTimers();
    await render();
    await act(async () => click(1));
    expect(routeNames()).toEqual(["index", "thread"]);
    await act(async () => vi.runOnlyPendingTimersAsync());
    expect(state.releaseChoice).not.toHaveBeenCalled();
    expect(state.report).not.toHaveBeenCalled();
  });
  it("returns to the existing chat when the picker is above the selected chat", async () => {
    shareOnStack("index", "thread");
    stack.routes[1] = { name: "thread", key: "thread", params: { botId: "example" } };
    await render();
    await act(async () => click(1));
    expect(routeNames()).toEqual(["index", "thread"]);
    expect(stack.routes[1]?.key).toBe("thread");
  });
  it.each([
    ["보통 곁가지로 돌아간다", { id: "side-1", temporaryUntil: null }, ["index", "thread"]],
    [
      "공유를 받지 않는 임시 대화 위에 본 대화를 연다",
      { id: "side-2", temporaryUntil: "2026-12-24T00:00:00.000Z" },
      ["index", "thread", "thread"],
    ],
    ["종류를 모르는 곁가지 위에 본 대화를 연다", { id: "side-3" }, ["index", "thread", "thread"]],
  ])("고른 봇의 곁가지가 바로 아래에 있으면 %s", async (_, side, names) => {
    if ("temporaryUntil" in side) noteSideChat(side);
    shareOnStack("index", "thread");
    const params = { botId: "example", sideThreadId: side.id };
    stack.routes[1] = { name: "thread", key: "thread", params };
    await render();
    await act(async () => click(1));
    expect(routeNames()).toEqual(names);
    expect(stack.routes[2]?.params).toEqual(names[2] && { botId: "example", name: "Bot" });
  });
  it("ignores a second selection before leaving the picker", async () => {
    await render();
    await act(async () => {
      click(1);
      click(1);
    });
    expect(state.choose).toHaveBeenCalledOnce();
    expect(state.cancel).not.toHaveBeenCalled();
  });
});

describe("sending straight to the main bot", () => {
  const main = { id: "chief", name: "Chief", spaceId: "space-b", threadId: "thread-b" };
  const link = () =>
    [...container.querySelectorAll("span")].find((text) => text.textContent?.startsWith("https"));
  const note = () => container.querySelector("input");
  const write = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(note(), text);
      note()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const send = () => container.querySelector<HTMLButtonElement>("#send")?.click();
  it("offers it only with a main bot, and then shows the whole text", async () => {
    await render();
    expect(note()).toBeNull();
    expect(link()?.dataset.lines).toBe("2");
    // An older server does not say which chat it goes to, so its chat opens instead.
    for (const known of [{ ...main, threadId: undefined }, main]) {
      expect(note()).toBeNull();
      await act(async () => root.unmount());
      state.main = known;
      await render();
    }
    expect(link()?.textContent).toBe("https://example.com");
    expect(link()?.dataset.lines).toBeUndefined();
    await write("Read this");
    await act(async () => send());
    expect(state.send).toHaveBeenCalledExactlyOnceWith(main, "Read this");
    expect(routeNames()).toEqual(["index", "share"]);
  });
  it("splits a wide window in half, and says so to the chat list", async () => {
    const list = () =>
      [...container.querySelectorAll("button")].find((button) => button.textContent === "Chat");
    const panel = () => list()?.previousElementSibling as HTMLElement | undefined;
    state.main = main;
    await render();
    expect(list()?.dataset.pane).toBeUndefined();
    await act(async () => root.unmount());
    state.window = { width: 914, height: 411 };
    await render();
    expect(list()?.dataset.pane).toBe("457");
    // 정해 둔 폭이어야 한다. `flex`로 나누면 세로에서 돌렸을 때 세로 칸의 높이가 폭에 더해진다.
    expect(panel()?.dataset).toMatchObject({ width: String(457 - 32) });
    expect(panel()?.dataset.flex).toBeUndefined();
    await act(async () => root.unmount());
    // 바로 보낼 봇이 없으면 목록이 아래에서 창 전체를 쓴다.
    state.main = undefined;
    await render();
    expect(list()?.dataset.pane).toBeUndefined();
  });
  it("keeps a note with its share, and keeps the share while the note is written", async () => {
    state.main = main;
    await render();
    await write("Read this");
    expect(state.renew).toHaveBeenCalledOnce();
    // Being sent, and back after a failure, it is still the same share.
    state.sending = state.pending;
    await act(async () => state.changed());
    expect(note()?.value).toBe("Read this");
    state.sending = null;
    state.pending = { text: "https://example.com/2", files: [], arrivedAt: 0, generation: 2 };
    await act(async () => state.changed());
    expect(link()?.textContent).toBe("https://example.com/2");
    expect(note()?.value).toBe("");
  });
  it("stays open while the taken share is sent, then opens the chat in the bot's Space", async () => {
    state.main = main;
    state.sending = state.pending;
    state.pending = null;
    await render();
    expect(routeNames()).toEqual(["index", "share"]);
    expect(link()).toBeDefined();
    await act(async () => state.direct.onSent(main));
    expect(routeNames()).toEqual(["index", "thread"]);
    expect(stack.routes[1]?.params).toEqual({ botId: "chief", name: "Chief", spaceId: "space-b" });
  });
  it.each([
    ["goes back to the bot's chat", {}, ["index", "thread"]],
    [
      "opens the main chat over a side chat",
      { sideThreadId: "side-1" },
      ["index", "thread", "thread"],
    ],
    ["opens the chat over another bot's", { botId: "other" }, ["index", "thread", "thread"]],
  ])("%s right underneath", async (_, params, names) => {
    noteSideChat({ id: "side-1", temporaryUntil: null });
    shareOnStack("index", "thread");
    stack.routes[1] = { name: "thread", key: "thread", params: { botId: "chief", ...params } };
    await render();
    await act(async () => state.direct.onSent(main));
    expect(routeNames()).toEqual(names);
  });
  it("says why a share did not go and keeps the picker open", async () => {
    await render();
    await act(async () => state.direct.onFailed("a.png (could not read)"));
    expect(state.alert).toHaveBeenCalledWith("Failed to send message", "a.png (could not read)");
    expect(routeNames()).toEqual(["index", "share"]);
  });
  it("applies closing and choosing only to the share on screen", async () => {
    state.main = main;
    state.sending = { text: "https://example.com/first", files: [], arrivedAt: 0, generation: 0 };
    await render();
    expect(link()?.textContent).toBe("https://example.com/first");
    await act(async () => click(container.querySelectorAll("button").length - 1));
    expect(state.choose).not.toHaveBeenCalled();
    await act(async () => click(0));
    expect(state.stop).toHaveBeenCalledOnce();
    expect(state.cancel).not.toHaveBeenCalled();
    // The newer one is next, and closes for good.
    state.sending = null;
    state.pending = { ...(state.pending as object) };
    await act(async () => state.changed());
    expect(link()?.textContent).toBe("https://example.com");
    await act(async () => click(0));
    expect(state.cancel).toHaveBeenCalledOnce();
    expect(routeNames()).toEqual(["index"]);
  });
  it("stops the send when the picker closes, and starts none while it leaves", async () => {
    state.main = main;
    await render();
    await act(async () => {
      click(0);
      send();
    });
    expect(state.stop).toHaveBeenCalledOnce();
    expect(state.send).not.toHaveBeenCalled();
  });
});
