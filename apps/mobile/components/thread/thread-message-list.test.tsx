// @vitest-environment jsdom

import { chatFindMatcher } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { ComponentProps, ReactNode, Ref } from "react";
import { act, createElement, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { rpc } from "../../lib/api/api";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { threadColumnPadding } from "../../lib/thread/scroll/thread-edges";
import type { ThreadListScroll } from "../../lib/thread/scroll/thread-list-scroll";
import { useThreadListScroll } from "../../lib/thread/scroll/thread-list-scroll";
import { latestThreadRowKey } from "../../lib/thread/scroll/thread-scroll";
import { useThreadSnapshot } from "../../lib/thread/thread-history";
import { useThreadSync } from "../../lib/thread/thread-sync";
import { transcriptRow, useThreadTranscript } from "../../lib/thread/thread-transcript";
import { useChatFindBar } from "./chat-find-bar";
import { ThreadMessageList } from "./thread-message-list";

const native = vi.hoisted(() => ({
  os: "ios",
  flat: null as Record<string, unknown> | null,
  scroll: null as Record<string, unknown> | null,
  scrollMounts: 0,
  offset: 0,
  type: null as ((text: string) => void) | null,
  back: null as (() => boolean) | null,
}));
const link = vi.hoisted(() => ({ up: true, changed: () => {} }));
const scope = vi.hoisted(() => ({ spaceId: "one", sessionGeneration: 1, selectionId: "one" }));

vi.mock("react-native", async () => {
  const { createElement, useEffect, useImperativeHandle } = await import("react");
  return {
    AccessibilityInfo: { announceForAccessibility: () => undefined },
    ActivityIndicator: () => null,
    BackHandler: {
      addEventListener: (_event: string, answer: () => boolean) => {
        native.back = answer;
        return { remove: () => (native.back = null) };
      },
    },
    FlatList: (props: Record<string, unknown>) => {
      native.flat = props;
      return createElement("div", { "data-list": "flat" });
    },
    Platform: {
      get OS() {
        return native.os;
      },
    },
    Pressable: ({ accessibilityLabel, disabled, onPress }: Record<string, never>) =>
      createElement("button", { "aria-label": accessibilityLabel, disabled, onClick: onPress }),
    ScrollView: (props: Record<string, unknown> & { children?: ReactNode; ref?: Ref<unknown> }) => {
      native.scroll = props;
      useImperativeHandle(props.ref, () => ({
        scrollTo: ({ y }: { y: number }) => (native.offset = y),
      }));
      useEffect(() => {
        native.scrollMounts += 1;
      }, []);
      return createElement("div", { "data-list": "scroll" }, props.children);
    },
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
    TextInput: (props: { onChangeText: (text: string) => void }) => {
      native.type = props.onChangeText;
      return createElement("input");
    },
    View: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  };
});

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: { dismiss: () => undefined },
}));
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => true }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("../../lib/api/api", () => ({
  captureApiRequestContext: async () => ({}),
  isServerReachable: () => link.up,
  subscribeServerReachable: (listener: () => void) => {
    link.changed = listener;
    return () => undefined;
  },
  rpc: vi.fn(),
  selectedSpaceId: () => scope.spaceId,
}));
vi.mock("../../lib/api/api-live", () => ({ subscribeThread: () => new Promise(() => undefined) }));
vi.mock("../../lib/api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../../lib/api/verified-scope", () => ({ isVerifiedScopeCurrent: () => true }));
vi.mock("../../lib/inbox/saved-chats", () => ({
  currentSavedChatsScope: () => scope,
  liveSavedChatsScope: async () => scope,
  matchesSavedChat: () => true,
  readSavedThread: () => null,
  savedChatsScope: async () => scope,
  savedChatTarget: () => "bot:bot-1",
  writeSavedThread: vi.fn(),
}));
vi.mock("../../lib/native/haptics", () => ({ getHapticsEnabled: () => false }));
vi.mock("../../lib/platform/store-review", () => ({ noteRunCompleted: vi.fn() }));
vi.mock("../../lib/preferences/response-streaming", () => ({
  getCachedResponseStreamingEnabled: () => false,
  subscribeResponseStreaming: () => () => undefined,
}));

vi.mock("./thread-scroll-surface", () => ({
  ThreadScrollSurface: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("./thread-list-controls", () => ({
  JumpToLatestButton: ({ insetEnd }: { insetEnd: number }) =>
    createElement("div", { "data-inset-end": String(insetEnd) }),
}));

vi.mock("../../lib/appearance/appearance", () => ({
  mobileTokens: () => ({ mutedForeground: "muted" }),
  resolveMobileAppearance: () => "light",
}));

type ListProps = ComponentProps<typeof ThreadMessageList>;

function flatten(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
  return (style as Record<string, unknown>) ?? {};
}

function scroll(
  overrides: {
    showPinnedPage?: boolean;
    detached?: boolean;
    jumpTarget?: string | null;
    pinnedTarget?: ThreadListScroll["pinnedTarget"];
  } = {},
) {
  return {
    helperViewport: { current: null },
    pinnedList: { current: null },
    list: { current: null },
    showPinnedPage: overrides.showPinnedPage ?? false,
    pinnedTarget: overrides.pinnedTarget ?? null,
    pinnedNewerCursor: null,
    behavior: { current: { onLayout: () => undefined, jumpToLatest: () => undefined } },
    state: { detached: overrides.detached ?? false, unread: false },
    jumpTarget: overrides.jumpTarget ?? null,
    performScroll: () => undefined,
    follow: () => undefined,
    liveListHandlers: {},
  } as unknown as ThreadListScroll;
}

function listProps(
  overrides: Partial<ListProps> & { showPinnedPage?: boolean; detached?: boolean } = {},
): ListProps {
  const { showPinnedPage, detached, ...rest } = overrides;
  return {
    scroll: scroll({ showPinnedPage, detached }),
    pinnedListHandlers: {} as ListProps["pinnedListHandlers"],
    threadKey: "thread-1",
    headerClearance: { padding: 80, minHeight: 80 },
    bottomInset: 0,
    columnPadding: threadColumnPadding({ left: 40, right: 8 }, false),
    visibleMessages: [],
    liveItems: [],
    renderItem: () => null,
    renderMessageRow: () => createElement("div"),
    loadEarlierControl: null,
    failedSendBubbles: null,
    errorNotice: null,
    workingFooter: null,
    loadingNewer: false,
    showLatest: () => undefined,
    findBar: null,
    ...rest,
  };
}

let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.os = "ios";
  native.flat = null;
  native.scroll = null;
  native.scrollMounts = 0;
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  container.remove();
});

it("pads message content and leaves the live list frame on the screen edge", async () => {
  const root = createRoot(container);
  await act(async () => root.render(createElement(ThreadMessageList, listProps())));
  const frame = flatten(native.flat?.style);
  const content = flatten(native.flat?.contentContainerStyle);
  expect(frame).toEqual({ flex: 1 });
  expect(content).toMatchObject({ paddingStart: 60, paddingEnd: 28, paddingBottom: 80 });
  await act(async () => root.unmount());
});

it("pads a pinned page the same way and keeps the jump button on the column edge", async () => {
  const root = createRoot(container);
  await act(async () =>
    root.render(createElement(ThreadMessageList, listProps({ showPinnedPage: true }))),
  );
  const frame = flatten(native.scroll?.style);
  const content = flatten(native.scroll?.contentContainerStyle);
  expect(frame).toEqual({ flex: 1 });
  expect(content).toMatchObject({ paddingStart: 60, paddingEnd: 28, paddingTop: 80 });
  expect(container.querySelector("[data-inset-end]")?.getAttribute("data-inset-end")).toBe("28");
  await act(async () => root.unmount());
});

it("swaps the live list's side padding for Android's mirrored inverted list only", async () => {
  native.os = "android";
  const root = createRoot(container);
  await act(async () => root.render(createElement(ThreadMessageList, listProps())));
  const live = flatten(native.flat?.contentContainerStyle);
  expect(live).toMatchObject({ paddingStart: 28, paddingEnd: 60 });
  await act(async () =>
    root.render(createElement(ThreadMessageList, listProps({ showPinnedPage: true }))),
  );
  const pinned = flatten(native.scroll?.contentContainerStyle);
  expect(pinned).toMatchObject({ paddingStart: 60, paddingEnd: 28 });
  await act(async () => root.unmount());
});

it("remounts the pinned list when re-jumping to the same message after dragging away", async () => {
  const root = createRoot(container);
  const pinned1 = {
    botId: "bot-1",
    messageId: "msg-1",
    threadId: "t-1",
    newerCursor: null,
    jumpId: 1,
  };
  await act(async () =>
    root.render(
      createElement(
        ThreadMessageList,
        listProps({
          scroll: scroll({ showPinnedPage: true, jumpTarget: "msg-1", pinnedTarget: pinned1 }),
        }),
      ),
    ),
  );
  expect(native.scrollMounts).toBe(1);

  // Dragging away clears jumpTarget while keeping the same pinned occurrence mounted.
  await act(async () =>
    root.render(
      createElement(
        ThreadMessageList,
        listProps({
          scroll: scroll({ showPinnedPage: true, jumpTarget: null, pinnedTarget: pinned1 }),
        }),
      ),
    ),
  );
  expect(native.scrollMounts).toBe(1);

  // Re-jumping to the same message gets a new jumpId so the row lays out and scrolls back.
  const pinned2 = { ...pinned1, jumpId: 2 };
  await act(async () =>
    root.render(
      createElement(
        ThreadMessageList,
        listProps({
          scroll: scroll({ showPinnedPage: true, jumpTarget: "msg-1", pinnedTarget: pinned2 }),
        }),
      ),
    ),
  );
  expect(native.scrollMounts).toBe(2);
  await act(async () => root.unmount());
});

const HEADER = 80;
const ROW = 100;
const special: Record<number, Partial<MobileMessage> | string> = {
  21: "주간회의에서 정한 할 일",
  41: "내일 회의 시간은 3시",
  // Drawn inside another message: the notice in the reply after it, the reaction under m299.
  200: { blocks: [{ kind: "child_bot", botId: "bot-2", name: "마케팅봇", status: "created" }] },
  300: { role: "user", replyToMessageId: "m299", blocks: [{ kind: "text", text: "👍" }] },
  465: "영수증을 보냈어요",
  480: "영수증을 받았어요",
  490: "회의는 끝났어요",
};
const chat = Array.from({ length: 500 }, (_, index): MobileMessage => {
  const own = special[index + 1] ?? `평범한 이야기 ${index + 1}`;
  const said = typeof own === "string" ? { blocks: [{ kind: "text" as const, text: own }] } : own;
  return { id: `m${index + 1}`, seq: index + 1, role: "bot", blocks: [], ...said };
});
const between = (from: number, to: number) => chat.slice(Math.max(0, from - 1), to);

/** A server holding all 500 messages; the chat opens with the newest 40. */
async function server(path: string, body: unknown) {
  const input = body as { q: string; around: { messageId: string } };
  if (path === "threads/find") {
    const matches = chatFindMatcher(input.q);
    const hits = chat.filter((message) => matches?.(JSON.stringify(message.blocks)));
    return { messageIds: hits.map((message) => message.id).reverse(), more: false };
  }
  const page = { threadId: "thread-1", botId: "bot-1", cursor: 500, run: null };
  if (path === "threads/get") return { ...page, messages: between(461, 500), olderCursor: 461 };
  const seq = Number(input.around.messageId.slice(1));
  return { ...page, messages: between(seq - 35, seq + 35), olderCursor: Math.max(1, seq - 35) };
}
const offline = async () => {
  throw new TypeError("Network request failed");
};

let screen: ReturnType<typeof useThreadSync> & { openFindBar: () => void };

/** The open chat as the screen puts it together. */
function Chat({ botId = "bot-1", focused = true }: { botId?: string; focused?: boolean }) {
  const history = useThreadSnapshot(false);
  const { openFindBar, renderFindBar } = useChatFindBar(botId);
  const { visibleMessages, setExpandedPeerMarkers } = useThreadTranscript(
    history.snap?.messages,
    false,
  );
  const scroll = useThreadListScroll({
    history,
    threadKey: botId,
    botId,
    anchor: HEADER,
    visibleBottomInset: 0,
    latestRowKey: latestThreadRowKey("m500"),
  });
  const sync = useThreadSync({
    history,
    scroll,
    botId,
    readOnly: false,
    foreground: true,
    focused,
    sessionEpoch: 1,
    userId: "user-1",
    activeBotId: useRef<string | undefined>(botId),
    activeGroupId: useRef<string | undefined>(undefined),
    readVisibleTarget: useRef<string | null>(null),
    setExpandedPeerMarkers,
    setError: vi.fn(),
    onRefreshed: vi.fn(),
    refreshMentionBots: async () => undefined,
    markReadIfVisible: vi.fn(),
  });
  screen = { ...sync, openFindBar };
  const props = listProps({
    scroll,
    visibleMessages,
    liveItems: visibleMessages.map((message) => ({ kind: "message" as const, message })).reverse(),
    renderMessageRow: ({ id }, options) =>
      createElement(Row, { key: id, id, index: options?.index ?? 0, scroll }),
    findBar: renderFindBar({
      ...sync,
      top: HEADER,
      columnPadding: threadColumnPadding({ left: 0, right: 0 }, false),
      focused,
      target: { botId },
      history,
      loadedMessages: visibleMessages,
      readingMessageId: scroll.readingMessageId,
    }),
  });
  return createElement(ThreadMessageList, props);
}

function Row({ id, index, scroll }: { id: string; index: number; scroll: ThreadListScroll }) {
  // Native lays rows out once the list is mounted.
  useEffect(() => scroll.layoutJumpRow(id, index * ROW, index), []);
  return createElement("i", null, id);
}

/** The pinned page's rows, and the one under the header; `at` is "latest" on the live list. */
function shown() {
  const ids = [...container.querySelectorAll("i")].map((row) => row.textContent);
  if (!container.querySelector("[data-list=flat]")) {
    return { at: ids[(native.offset + HEADER) / ROW], ids };
  }
  const items = native.flat?.data as ListProps["liveItems"];
  return { at: "latest", ids: items.map((item) => "message" in item && item.message.id).reverse() };
}
/** What the find bar says; null when it is closed. */
function bar() {
  if (!container.querySelector("input")) return null;
  return [...container.querySelectorAll("span")].map((text) => text.textContent).join(" ");
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
function press(label: string) {
  act(() => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click());
  return settle();
}
async function find(text: string) {
  act(() => screen.openFindBar());
  act(() => native.type?.(text));
  await settle(250);
}
async function setLink(up: boolean) {
  link.up = up;
  act(() => link.changed());
  await settle();
}
/** Drags the live list up until `top` and the message after it are the first on screen. */
function readBack(top: string) {
  const list = native.flat as unknown as ThreadListScroll["liveListHandlers"] & ListProps;
  const size = { contentSize: { height: 4000 }, layoutMeasurement: { height: 300 } };
  const at = (y: number) => ({ nativeEvent: { contentOffset: { y }, ...size } }) as never;
  const ids = shown().ids.reverse();
  const rows = ids.map((id, index) => ({ index, item: { kind: "message", message: { id } } }));
  const first = ids.indexOf(top);
  act(() => {
    list.onScrollBeginDrag(at(0));
    list.onScroll(at(500));
    list.onViewableItemsChanged({ viewableItems: rows.slice(first - 1, first + 1) } as never);
  });
}

describe("find in chat", () => {
  let root: ReturnType<typeof createRoot>;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.mocked(rpc)
      .mockReset()
      .mockImplementation(server as never);
    link.up = true;
    root = createRoot(container);
    act(() => root.render(createElement(Chat)));
    await settle();
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it("opens matches the chat has not loaded, older ones with Previous, and closes at the latest", async () => {
    await find("회의");
    const visited = [`${shown().at} ${bar()}`];
    for (const label of ["Previous", "Previous", "Previous", "Next"]) {
      await press(`${label} match`);
      const { at, ids } = shown();
      visited.push(`${at} ${bar()}`);
      // The page has no gap that the reader could scroll across unnoticed.
      const first = chat.findIndex((message) => message.id === ids[0]);
      expect(ids).toEqual(between(first + 1, first + ids.length).map((message) => message.id));
    }
    expect(visited).toEqual(["m490 1/3", "m41 2/3", "m21 3/3", "m490 1/3", "m21 3/3"]);
    await press("Close");
    expect(shown()).toEqual({ at: "latest", ids: between(461, 500).map(({ id }) => id) });
    expect(bar()).toBeNull();
  });

  // The phone's engine has no `toSorted`, and an error thrown here takes the whole chat off screen.
  it("keeps the message being read on an engine without toSorted", async () => {
    const toSorted = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
    Reflect.deleteProperty(Array.prototype, "toSorted");
    onTestFinished(() => void Object.defineProperty(Array.prototype, "toSorted", toSorted ?? {}));
    readBack("m470");
    await find("회의");
    await press("Close");
    expect(shown().at).toBe("m471");
  });

  it.each(["Close", "Back"])("returns to the message being read with %s", async (way) => {
    readBack("m470");
    // The second time, the chat is on the pinned page that the first return opened.
    for (const _ of ["live", "pinned"]) {
      await find("할일");
      await find("회의");
      await press("Previous match");
      expect(shown().at).toBe("m41");
      if (way === "Close") await press("Close");
      else act(() => void expect(native.back?.()).toBe(true));
      await settle();
      expect(shown().at).toBe("m471");
      expect(bar()).toBeNull();
    }
    // A reader who already left the matches stays where they are.
    await find("회의");
    act(() => screen.showLatest());
    await press("Close");
    expect(shown().at).toBe("latest");
  });

  it("leaves Back to a screen over the chat, and the bar to the chat it was opened in", () => {
    act(() => screen.openFindBar());
    expect(native.back).not.toBeNull();
    act(() => root.render(createElement(Chat, { focused: false })));
    expect(native.back).toBeNull();
    for (const botId of ["bot-2", "bot-1"]) {
      act(() => root.render(createElement(Chat, { botId })));
      expect(bar()).toBeNull();
    }
  });

  it.each([
    ["a new bot's notice", "마케팅봇", "m200", "m201"],
    ["a reaction", "👍", "m300", "m299"],
  ])("opens the message that %s is drawn in", async (_case, query, id, row) => {
    await find(query);
    expect(`${shown().at} ${bar()}`).toBe(`${row} 1/1`);
    // A pin or a quote asks the server; the find bar opens what is loaded without it.
    for (const open of [screen.openMessage, jumpTo]) {
      act(() => screen.openMessage("m490"));
      await settle();
      act(() => open(id));
      await settle();
      expect(shown().at).toBe(row);
    }
  });
  const jumpTo = (messageId: string) => void screen.applyMessageJump({ botId: "bot-1", messageId });

  it("searches the loaded messages when the server does not answer, and says why", async () => {
    vi.mocked(rpc).mockImplementation(offline as never);
    await find("회의");
    const lost = "Not connected. Searched only the loaded messages.";
    expect(`${shown().at} ${bar()}`).toBe(`m490 1/1 ${lost}`);
    await find("할일");
    expect(bar()).toBe(`No matches ${lost}`);

    const failed = "Could not search the whole chat. Searched only the loaded messages.";
    const timeout = Object.assign(new Error("Request timed out"), { name: "TimeoutError" });
    // A server from before threads/find refuses the call.
    for (const error of [Object.assign(new Error("Not Found"), { status: 404 }), timeout]) {
      vi.mocked(rpc).mockRejectedValue(error);
      await find("회의는");
      expect(bar()).toBe(`1/1 ${failed}`);
      await find("");
    }
    await find("회의");
    vi.mocked(rpc).mockClear();
    await setLink(false);
    await setLink(true);
    // Searching again on every reconnect would repeat the slow search.
    expect(rpc).not.toHaveBeenCalled();
    await setLink(false);
    await find("회의는");
    expect(bar()).toBe(`1/1 ${lost}`);
  });

  it("keeps to the open page without a connection, as it could not load that page again", async () => {
    await act(async () => screen.openMessage("m41"));
    vi.mocked(rpc).mockImplementation(offline as never);
    await find("회의");
    expect(`${shown().at} ${bar()}`).toContain("m41 1/2");
    await press("Previous match");
    expect(shown().at).toBe("m21");
    await press("Close");
    expect(shown().at).toBe("m41");
  });

  it("searches the whole chat once the connection is back, and stays at the match on screen", async () => {
    vi.mocked(rpc).mockImplementation(offline as never);
    await setLink(false);
    await find("영수증");
    const answer = deferred<unknown>();
    vi.mocked(rpc)
      .mockReset()
      .mockReturnValue(answer.promise as never);
    await setLink(true);
    await press("Previous match");
    expect(`${shown().at} ${bar()}`).toContain("m465 2/2 Not connected.");
    answer.resolve({ messageIds: ["m495", "m480", "m465", "m30"], more: false });
    await settle();
    expect(`${shown().at} ${bar()}`).toBe("m465 3/4");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("searches again only once while the server keeps failing", async () => {
    vi.mocked(rpc).mockImplementation(offline as never);
    await setLink(false);
    await find("회의");
    vi.mocked(rpc).mockClear();
    // Other requests get through, and each one says the server is back.
    for (let turn = 0; turn < 5; turn++) {
      await setLink(false);
      await setLink(true);
    }
    expect(rpc).toHaveBeenCalledTimes(1);
    // A new search gets its own try, also when the connection is back before the broken one ends.
    await setLink(false);
    await find("할일");
    const broken = deferred<never>();
    vi.mocked(rpc)
      .mockImplementation(server as never)
      .mockReturnValueOnce(broken.promise);
    await find("회의");
    await setLink(true);
    broken.reject(new TypeError("Network request failed"));
    await settle();
    expect(bar()).toBe("1/3");
  });

  it("drops the answer to a query that has since changed", async () => {
    const slow = deferred<unknown>();
    vi.mocked(rpc).mockImplementation(((path: string, body: { q: string }) =>
      path === "threads/find" && body.q === "회" ? slow.promise : server(path, body)) as never);
    await find("회");
    await find("할일");
    slow.resolve({ messageIds: ["m490"], more: false });
    await settle();
    expect(`${shown().at} ${bar()}`).toBe("m21 1/1");
  });
});

it("finds the row of a reaction folded away with the peer reply it is on", () => {
  const received = { fromBotId: "bot-3", fromBotName: "Coder", text: "Check this." };
  const peer = { role: "bot", runId: "run-peer" } as const;
  const text = (text: string) => [{ kind: "text" as const, text }];
  const messages: MobileMessage[] = [
    { ...peer, id: "received", seq: 1, blocks: [{ kind: "bot_message_received", ...received }] },
    { ...peer, id: "reply", seq: 2, blocks: text("확인했어요") },
    { id: "reaction", seq: 3, role: "user", replyToMessageId: "reply", blocks: text("👍") },
  ];
  expect(transcriptRow(messages, "reaction")).toEqual({ messageId: "reply", markerId: "received" });
});
