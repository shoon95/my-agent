// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { MessageBlock } from "@rakazo/contracts";
import { MAX_OPEN_TEMPORARY_CHATS, outgoingDraftAnswer } from "@rakazo/contracts";
import type { CardPhrase } from "@rakazo/core";
import {
  joinWords,
  localTimezone,
  row,
  say,
  separateAskAnswers,
  webDirectionsUrl,
} from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { messages as korean } from "@rakazo/i18n/locales/ko/messages.po";
import { router, useIsFocused, usePreventRemove } from "expo-router";
import type { ComponentProps, FormEvent, ReactNode, Ref } from "react";
import { act, createContext } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { AlertButton, Modal, SectionListProps } from "react-native";
import { Alert, Linking, Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type * as Api from "../../lib/api/api";
import type { MobileMessage } from "../../lib/api/mobile-types";
import "../../lib/composer/composer-disk.test-support";

vi.mock("react-native", async () => {
  const { createElement, Fragment, useImperativeHandle } = await import("react");
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style)
      ? Object.assign({}, ...style.map(flatten))
      : ((style as Record<string, unknown>) ?? {});
  const element =
    (tag: string) =>
    ({
      children,
      style,
      onLayout,
      onChangeText,
      onPress,
      onLongPress,
      numberOfLines,
      disabled,
      accessibilityActions,
      onAccessibilityAction,
      accessibilityState,
      accessibilityRole,
      accessibilityLabel,
      pointerEvents,
      onTouchStart,
      onTouchEnd,
      ref,
    }: {
      children?: ReactNode;
      style?: unknown;
      onLayout?: (event: { nativeEvent: { layout: object } }) => void;
      onChangeText?: (text: string) => void;
      onPress?: () => void;
      onLongPress?: () => void;
      numberOfLines?: number;
      disabled?: boolean;
      accessibilityActions?: readonly { name: string; label?: string }[];
      onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
      accessibilityState?: { checked?: boolean; expanded?: boolean; selected?: boolean };
      accessibilityRole?: string;
      accessibilityLabel?: string;
      pointerEvents?: string;
      onTouchStart?: () => void;
      onTouchEnd?: () => void;
      ref?: Ref<unknown>;
    }) => {
      useImperativeHandle(ref, () => ({
        measureInWindow: (done: (...values: number[]) => void) => done(0, 100, 300, 200),
      }));
      return createElement(
        tag,
        {
          "data-style": JSON.stringify(flatten(style)),
          "data-number-of-lines": numberOfLines,
          "aria-checked": accessibilityState?.checked,
          "aria-expanded": accessibilityState?.expanded,
          "aria-pressed": accessibilityState?.selected || undefined,
          disabled,
          "data-actions": accessibilityActions?.map((action) => action.name).join(" "),
          "data-action-labels": accessibilityActions?.map((action) => action.label).join("|"),
          role: accessibilityRole,
          "aria-label": accessibilityLabel,
          "data-pointer-events": pointerEvents,
          onInput:
            onChangeText &&
            (({ currentTarget }: FormEvent<HTMLInputElement>) => onChangeText(currentTarget.value)),
          onClick: onPress,
          onTouchStart,
          onTouchEnd,
          // A View has no press handlers, so a long press on one does nothing.
          onContextMenu: tag === "div" ? undefined : onLongPress,
          // Stands in for the layout pass: the event says where the view was laid out.
          onScroll:
            onLayout &&
            (({ nativeEvent }: { nativeEvent: CustomEvent<object> }) =>
              onLayout({ nativeEvent: { layout: nativeEvent.detail } })),
          // Stands in for an assistive-technology action: the key names the action.
          onKeyDown:
            onAccessibilityAction &&
            ((event: KeyboardEvent) =>
              onAccessibilityAction({ nativeEvent: { actionName: event.key } })),
        },
        children,
      );
    };
  return {
    ActivityIndicator: () => createElement("span", { role: "progressbar" }),
    Alert: { alert: vi.fn() },
    Modal: ({ children, visible, onRequestClose }: ComponentProps<typeof Modal>) =>
      visible ? createElement("dialog", { onCancel: onRequestClose }, children) : null,
    Keyboard: { dismiss() {} },
    I18nManager: { isRTL: false },
    Image: ({ source, onError }: { source: { uri: string }; onError?: () => void }) =>
      createElement("img", { src: source.uri, onError }),
    ScrollView: ({
      children,
      horizontal,
      snapToInterval,
      decelerationRate,
      showsHorizontalScrollIndicator,
    }: {
      children?: ReactNode;
      horizontal?: boolean;
      snapToInterval?: number;
      decelerationRate?: string;
      showsHorizontalScrollIndicator?: boolean;
    }) =>
      createElement(
        "section",
        {
          "data-snap": JSON.stringify({
            horizontal,
            snapToInterval,
            decelerationRate,
            showsHorizontalScrollIndicator,
          }),
        },
        children,
      ),
    Appearance: { getColorScheme: () => "light", addChangeListener: () => ({ remove() {} }) },
    Linking: { openURL: vi.fn().mockResolvedValue(undefined) },
    Platform: { OS: "ios", select: (options: { ios?: unknown }) => options.ios },
    Pressable: element("button"),
    SectionList: ({ sections, keyExtractor, renderItem }: SectionListProps<unknown>) =>
      sections.flatMap(({ data }) =>
        data.map((item: unknown, index: number) => (
          <Fragment key={keyExtractor!(item, index)}>{renderItem!({ item } as never)}</Fragment>
        )),
      ),
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: element("span"),
    TextInput: element("input"),
    View: element("div"),
    useWindowDimensions: () => ({ width: 393, height: 852, scale: 1, fontScale: 1 }),
  };
});

vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  return {
    default: { View },
    useAnimatedStyle: (style: () => unknown) => style(),
    useReducedMotion: () => true,
    useSharedValue: (value: number) => ({ value }),
    withTiming: (value: number) => value,
  };
});

vi.mock("../../lib/notifications/live-notifications", () => ({
  resumeLiveNotifications: vi.fn(),
  dismissThreadNotifications: vi.fn(),
}));
vi.mock("../../lib/messages/message-action-sheet", () => ({ presentMessageActionSheet: vi.fn() }));
const space = vi.hoisted(() => ({ news: () => {} }));
vi.mock("../../lib/api/roster-signals", () => ({
  useLiveStream: () => undefined,
  useSpaceChanges: (_kind: string, onChange: () => void) => {
    space.news = onChange;
  },
}));
vi.mock("../../lib/layout/side-insets", () => ({
  useSheetPadding: () => ({}),
  useSideInsets: () => ({ paddingRight: 48 }),
}));
vi.mock("../../lib/native/haptics", () => ({ hapticSuccess: () => undefined }));
vi.mock("../../lib/navigation/screen-header", () => ({ useScreenHeader: vi.fn() }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/platform/app-foreground", () => ({
  useAppActive: () => true,
  useAppForeground: () => true,
}));
vi.mock("../../lib/api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
const keptPhoto = vi.hoisted(() => vi.fn());
vi.mock("../../lib/artifacts/artifact-open", () => ({
  imageArtifactPreview: keptPhoto,
  peekImageArtifactPreview: () => undefined,
  subscribeImageArtifactPreview: () => () => undefined,
  openMobileArtifact: vi.fn(),
  textMobileArtifact: async () => "<p>Example app</p>",
}));

const appWebView = vi.hoisted(() =>
  vi.fn(
    (_props: {
      onMessage: (event: { nativeEvent: { data: string } }) => void;
      onRenderProcessGone?: () => void;
    }) => null,
  ),
);
vi.mock("react-native-webview", () => ({ WebView: appWebView }));

vi.mock("../../lib/native/native", () => ({
  native: { fill: "fill", fillPressed: "fill-pressed" },
  useMobileTokens: () => ({}),
  useThemedStyles: (create: () => unknown) => create(),
  useResolvedAppearance: () => "light",
}));

const linkConfirm = vi.hoisted(() => vi.fn());
const loadedImages = vi.hoisted(() => new Set<string>());

vi.mock("@rakazo/chat-ui/native", () => ({
  MarkdownLongPressContext: createContext(undefined),
  ChatMarkdown: ({ children }: { children: string }) => <p>{children}</p>,
  withBlockMentions: <T,>(blocks: T) => blocks,
  markdownCodeBlocks: () => [],
  useNativeLinkConfirm: () => linkConfirm,
  useLinkFavicon: () => ({ icon: null, unusable: () => undefined }),
  // Most cases read as someone who turned on loading web images.
  RemoteImagesContext: createContext(true),
  remoteImageRenders: (href: string, loadRemote: boolean) => loadRemote || loadedImages.has(href),
  markRemoteImageLoaded: (href: string) => loadedImages.add(href),
}));

vi.mock("expo-application", () => ({ applicationId: "app.example.test" }));
vi.mock("expo-clipboard", () => ({}));
vi.mock("../../lib/calls/call-session", () => ({
  callClock: { subscribe: () => () => {}, startedAt: () => null },
}));
vi.mock("../messages/message-action-menu", () => ({ presentMessageMenu: vi.fn() }));
vi.mock("../messages/message-context-menu", () => ({
  MessageContextMenu: vi.fn(({ children }: { children: ReactNode }) => children),
}));
vi.mock("../messages/message-caption", () => ({
  MessageCaption: ({ text, sharedText }: { text: string; sharedText?: string }) => (
    <>
      <span>{text}</span>
      {sharedText ? <blockquote>{sharedText}</blockquote> : null}
    </>
  ),
}));
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => <i /> }));
vi.mock("../native/native-symbol", () => ({
  NativeSymbol: ({ ios }: { ios: string }) => <i data-symbol={ios} />,
}));
vi.mock("../native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    accessibilityLabel,
    onPress,
    disabled,
    selected,
  }: {
    label: string;
    accessibilityLabel?: string;
    onPress?: () => void;
    disabled?: boolean;
    selected?: boolean;
  }) => (
    <button
      aria-label={accessibilityLabel}
      type="button"
      onClick={onPress}
      disabled={disabled}
      aria-pressed={selected || undefined}
    >
      {label}
    </button>
  ),
}));
// Cards this file doesn't exercise; each has its own tests.
vi.mock("./ask-block", () => ({ AskBlock: () => null }));
vi.mock("../cards/AppConnectCard", () => ({ AppConnectCard: () => null }));
vi.mock("../integrations/plugin-icon", () => ({ PluginIcon: () => null }));
vi.mock("../cards/PhoneCallCard", () => ({ PhoneCallCard: () => null }));
vi.mock("./routine-event-row", () => ({ RoutineEventRows: () => null }));
vi.mock("../media/audio-attachment", () => ({ AudioAttachment: () => null }));
vi.mock("../cards/ChoiceCard", () => ({ ChoiceCard: () => null }));
vi.mock("../cards/ImportSetupCard", () => ({ ImportSetupCard: () => null }));
vi.mock("../cards/ComputerCard", () => ({ ComputerCard: () => null }));
vi.mock("../../lib/pages/page-card", () => ({ PageCard: () => null }));
vi.mock("../media/inline-image-attachment", () => ({
  InlineImageAttachment: ({ name, onOpen }: { name: string; onOpen: () => void }) => (
    <button type="button" aria-label={name} onClick={onOpen} />
  ),
}));
vi.mock("../media/image-attachment-deck", () => ({
  ImageAttachmentDeck: ({
    images,
    onOpen,
  }: {
    images: { artifactId: string; name: string; mimeType: string }[];
    onOpen: (image: unknown, images: unknown[]) => void;
  }) => {
    const gallery = images.map(({ artifactId, name, mimeType }) => ({
      artifactId,
      name,
      mimeType,
    }));
    return (
      <button
        type="button"
        aria-label={images.map((image) => image.name).join(" ")}
        onClick={() => onOpen(gallery[0], gallery)}
      />
    );
  },
}));
vi.mock("../cards/change-undo", () => ({
  ChangeUndo: () => null,
  isUndoableChange: () => false,
}));

vi.mock("../../lib/api/api", async (original) => ({
  ...(await original<typeof Api>()),
  rpc: vi.fn(async () => ({ ok: true })),
}));

import { RemoteImagesContext } from "@rakazo/chat-ui/native";
import { rpc } from "../../lib/api/api";
import { ComposerKeyContext, subscribeComposerOffer } from "../../lib/composer/composer-offer";
import { setDeviceDateFormatForTests } from "../../lib/i18n/i18n";
import { approvalText } from "../../lib/inbox/approval-selection";
import { presentMessageActionSheet } from "../../lib/messages/message-action-sheet";
import { useScreenHeader } from "../../lib/navigation/screen-header";
import { answersForAllowedRun } from "../../lib/personal-calendar/allowed-runs";
import { queryClient, refreshRpcQueries, rpcQuery } from "../../lib/query/query";
import { sideChatKind } from "../../lib/thread/side-chat-kind";
import { temporaryChatEnds } from "../../lib/thread/temporary-chat-label";
import { ThreadReadOnlyContext } from "../../lib/thread/thread-read-only";
import { McpApprovalCard } from "../cards/McpApprovalCard";
import { PendingApprovalsScreen } from "../inbox/pending-approvals";
import { presentMessageMenu } from "../messages/message-action-menu";
import { MessageContextMenu } from "../messages/message-context-menu";
import { MessageBubble } from "./message-bubble";
import { MessageRow } from "./message-row";
import { useSideChats } from "./side-chats";
import { useThreadRows } from "./thread-rows";

setDeviceDateFormatForTests({ hourCycle: "h23" });
const at = say("moment", "2026-12-24T09:00:00", localTimezone());
/** `at` in the dates and the clock of the phone, whichever language its catalog is in. */
const nine = "Thursday, December 24, 2026 at 09:00";

type BubbleProps = ComponentProps<typeof MessageBubble>;

/** A message in the chat whose composer is `composerKey`. */
function Bubble({
  composerKey = "bot-1",
  ...props
}: Partial<BubbleProps> & Pick<BubbleProps, "message"> & { composerKey?: string }) {
  return (
    <ComposerKeyContext value={composerKey}>
      <MessageBubble
        botId="bot-1"
        approvalTarget={props.groupId ? { groupId: props.groupId } : { botId: "bot-1" }}
        bots={[]}
        showBotSenderName={false}
        canAnswer={false}
        canDismiss={false}
        onAnswer={async () => undefined}
        onOpenBot={() => undefined}
        onOpenComputer={() => undefined}
        onPreviewFile={() => undefined}
        onPreviewImage={() => undefined}
        onOpenPeerChat={() => undefined}
        actionProps={{}}
        {...props}
      />
    </ComposerKeyContext>
  );
}

type RowProps = ComponentProps<typeof MessageRow>;

function Row(props: Partial<RowProps> & Pick<RowProps, "message">) {
  return (
    <MessageRow
      actions={{} as RowProps["actions"]}
      botId="bot-1"
      bubbleBotId="bot-1"
      sideThreadId={undefined}
      showBotSenderName={false}
      bots={[]}
      readOnly={false}
      onCall={false}
      canAnswer
      canDismiss={false}
      viewerId="me"
      highlighted={false}
      separator={false}
      headerAdjacent={false}
      unreadDivider={false}
      markedUnread={false}
      replyAuthor=""
      waitingForUser={false}
      inGroup={false}
      columnWidth={393}
      enableJump={false}
      index={0}
      selecting={false}
      selected={false}
      {...props}
    />
  );
}

const longQuestion =
  "Should I move the weekly planning notes into the shared folder and tell everyone on the project where to find them from now on?";

type CardStyle = { width?: unknown; maxWidth?: unknown };

function styleOf(element: Element | null | undefined): CardStyle {
  if (!element) throw new Error("missing card");
  return JSON.parse(element.getAttribute("data-style") ?? "{}");
}

describe("thread cards", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    i18n.activate("en");
  });

  const helper = (agentId = "agent-1"): MessageBlock => ({
    kind: "subagent",
    agentId,
    name: agentId,
    status: "completed",
    task: "Check the plan",
  });
  const child: MessageBlock = {
    kind: "child_bot",
    botId: "child-1",
    name: "Planner",
    status: "created",
  };
  const cloud: MessageBlock = {
    kind: "cloud_agent",
    agentId: "cloud-1",
    url: "https://example.test/task",
    title: "Remote task",
    status: "finished",
  };
  const text = (value: string): MessageBlock => ({ kind: "text", text: value });
  const actions = ["allow", "deny"].map((id) => ({ id, label: id }));
  const approval = {
    kind: "ask" as const,
    text: "Send it?",
    approvalEffectId: "effect-1",
    actions,
  };

  function renderBlocks(blocks: MessageBlock[], overrides = {}, role: "bot" | "user" = "bot") {
    act(() =>
      root.render(
        <Bubble
          botId="bot-1"
          bots={[]}
          message={{ id: "message-1", role, blocks }}
          canAnswer={false}
          actionProps={{}}
          {...overrides}
        />,
      ),
    );
  }

  it("임시 대화의 메시지 메뉴에는 읽어 주기와 페이지로 만들기가 없다", () => {
    const message = { id: "message-1", role: "bot" as const, blocks: [text("A **long** reply")] };
    const menu = (temporary: boolean) => {
      act(() => root.render(<Row message={message} sideThreadId="side-1" temporary={temporary} />));
      return container.querySelector("[data-actions]")!.getAttribute("data-actions")!.split(" ");
    };
    const ordinary = menu(false);
    expect(ordinary).toEqual(expect.arrayContaining(["speak", "sharePage"]));
    expect(menu(true)).toEqual(ordinary.filter((name) => !["speak", "sharePage"].includes(name)));
  });

  it("임시 대화를 여는 단추는 봇의 답에만 있고, 못 여는 까닭까지 화면 읽기로 읽힌다", () => {
    const label = "Temporary chat. Choose another model.";
    const startTemporaryChat = vi.fn();
    const menu = (id: string, role: "bot" | "user", temporaryChatLabel?: string) => {
      const message = { id, role, blocks: [text("A reply")] };
      const actions = { startTemporaryChat } as unknown as RowProps["actions"];
      act(() => root.render(<Row {...{ message, actions, temporaryChatLabel }} />));
      return container.querySelector("[data-actions]")!;
    };
    const names = (row: Element) => row.getAttribute("data-actions")!.split(" ");
    for (const row of [
      ["message-1", "bot"],
      ["message-1", "user", label],
      ["progress:1", "bot", label],
    ])
      expect(names(menu(...(row as [string, "bot"])))).not.toContain("temporaryChat");
    const row = menu("message-1", "bot", label);
    expect(row.getAttribute("data-action-labels")!.split("|")).toContain(label);
    act(() => {
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "temporaryChat", bubbles: true }));
    });
    expect(startTemporaryChat).toHaveBeenCalledExactlyOnceWith("message-1");

    // 길게 눌러 여는 메뉴는 폰마다 다르다. 아이폰은 번호로, 안드로이드는 줄마다 부른다.
    const held = () => vi.mocked(MessageContextMenu).mock.lastCall![0];
    expect(held().actions).toContainEqual({ id: "temporaryChat", title: "Temporary chat" });
    held().onAction("temporaryChat");
    expect(startTemporaryChat).toHaveBeenCalledTimes(2);
    Object.assign(Platform, { OS: "android" });
    onTestFinished(() => void Object.assign(Platform, { OS: "ios" }));
    menu("message-1", "bot", label);
    held().onLongPress!({ nativeEvent: {} } as never);
    const rows = vi.mocked(presentMessageMenu).mock.lastCall![0].groups.flat();
    rows.find(({ text }) => text === "Temporary chat")!.onPress();
    expect(startTemporaryChat).toHaveBeenCalledTimes(3);
  });

  const rowsOf = (visibleMessages: unknown[]) => ({
    transcript: { visibleMessages, reactionView: {}, exchanges: {} },
    snap: null,
    mentionBots: [],
    rowActions: {},
  });
  it("임시 대화 단추가 늦게 생기면 이미 그린 줄도 다시 그린다", () => {
    const rows = rowsOf([]);
    const drawn: unknown[] = [];
    function Rows({ temporaryChatLabel }: { temporaryChatLabel?: string }) {
      drawn.push(useThreadRows({ ...rows, temporaryChatLabel } as never).listExtraData);
      return null;
    }
    for (const label of [undefined, undefined, "Temporary chat"])
      act(() => root.render(<Rows temporaryChatLabel={label} />));
    expect(drawn[1]).toBe(drawn[0]);
    expect(drawn[2]).not.toBe(drawn[0]);
  });

  describe("임시 대화를 여는 길", () => {
    const HOUR = 3_600_000;
    const until = (hours: number) => new Date(Date.UTC(2026, 11, 25, 5, 20) + hours * HOUR);
    const chat = (id: string, hours: number, botName = "Chief") => ({
      id,
      botName,
      temporaryUntil: until(hours).toISOString(),
    });
    const refuse = (code: string) => Promise.reject(Object.assign(new Error("server"), { code }));
    let answers: Record<string, () => unknown>;
    let chats: ReturnType<typeof useSideChats>;
    let bot: string | undefined;
    let asked: () => string[];
    function Chats() {
      chats = useSideChats(bot, [{ id: "message-1" }, { id: "message-2" }]);
      return [...chats.receipts.values()];
    }
    const draw = () => act(async () => root.render(<Chats />));
    const press = (run: (() => unknown) | undefined) => act(async () => void run!());
    const expectSent = (path: string, input: object) =>
      expect(rpc).toHaveBeenCalledWith(path, input, expect.anything());
    const sheet = () => vi.mocked(presentMessageActionSheet).mock.lastCall![0];
    const alert = () => vi.mocked(Alert.alert).mock.lastCall!;
    const button = (name: string) =>
      (alert()[2] as AlertButton[]).find(({ text }) => text === name)!.onPress as () => void;

    beforeEach(async () => {
      queryClient.clear();
      vi.mocked(Alert.alert).mockClear();
      vi.mocked(presentMessageActionSheet).mockClear();
      vi.mocked(useIsFocused).mockReturnValue(true);
      bot = "bot-1";
      answers = {
        "threads/sideChats": () => [],
        "threads/temporaryChatSupport": () => ({ refusal: null }),
        "threads/openTemporaryChat": () => chat("new", 24),
        "threads/closeTemporaryChat": () => ({ ok: true }),
      };
      vi.mocked(rpc)
        .mockReset()
        .mockImplementation((async (path: string) => answers[path]!()) as never);
      asked = () =>
        vi
          .mocked(rpc)
          .mock.calls.flatMap(([path]) =>
            /open|close|start|send|Chats$/.test(path) && path !== "threads/sideChats" ? [path] : [],
          );
      await draw();
      await act(() => vi.waitFor(() => expect(chats.hiddenSlashActions).toEqual([])));
    });

    it("그 답에 매달아 열고, 옮겨 가기 전에 임시 대화로 적는다", async () => {
      vi.mocked(router.push).mockImplementation(() => {
        expect(sideChatKind("new")).toBe("temporary");
      });
      const { start } = chats.temporaryChat!;
      await press(() => {
        start("message-1");
        start("message-1");
      });
      expectSent("threads/openTemporaryChat", { botId: "bot-1", messageId: "message-1" });
      expect(asked()).toHaveLength(1);
      expect(router.push).toHaveBeenCalledExactlyOnceWith({
        pathname: "/thread",
        params: { botId: "bot-1", sideThreadId: "new" },
      });
    });

    it("못 열면 까닭만 알리고 다른 대화로 대신 열지 않는다", async () => {
      answers["threads/temporaryChatSupport"] = () => ({ refusal: "TEMPORARY_CHAT_MODEL" });
      answers["threads/openTemporaryChat"] = () => refuse("TEMPORARY_CHAT_MODEL");
      const why = /cannot use a model that runs through a signed-in app/;
      await act(() => refreshRpcQueries("threads/temporaryChatSupport"));
      await act(() => vi.waitFor(() => expect(chats.temporaryChat!.label).toMatch(why)));
      await press(chats.temporaryChat!.start);
      expect(alert().slice(0, 2)).toEqual(["Temporary chat", expect.stringMatching(why)]);
      expect(asked()).toEqual(["threads/openTemporaryChat"]);
      expect(router.push).not.toHaveBeenCalled();
    });

    it("여는 사이 그 답이 지워졌으면 그렇게 알리고, 단추는 그대로 둔다", async () => {
      answers["threads/openTemporaryChat"] = () => refuse("NOT_FOUND");
      await press(chats.temporaryChat!.start);
      expect(alert().slice(0, 2)).toEqual(["Temporary chat", "Original message unavailable"]);
      expect(asked()).toEqual(["threads/openTemporaryChat"]);
      expect(router.push).not.toHaveBeenCalled();
      expect(chats.hiddenSlashActions).toEqual([]);
    });

    it("이것을 모르는 옛 서버와, 그룹과 곁가지에는 여는 단추가 없다", async () => {
      queryClient.clear();
      answers["threads/temporaryChatSupport"] = () => refuse("NOT_FOUND");
      bot = "bot-old";
      await draw();
      expect(chats.temporaryChat).toBeUndefined();
      expect(chats.hiddenSlashActions).toEqual(["temporary-chat"]);
      // 그룹과 곁가지의 화면은 봇 id를 넘기지 않는다.
      bot = undefined;
      await draw();
      expect(chats.temporaryChat).toBeUndefined();
      expect(chats.hiddenSlashActions).toEqual(["side-chat", "temporary-chat"]);
    });

    describe("상한이 찼을 때", () => {
      const full = () =>
        Array.from({ length: MAX_OPEN_TEMPORARY_CHATS }, (_, i) => ({
          ...chat(`open-${i}`, i),
          botId: "bot-9",
          messageId: "message-9",
          botArchived: i === 3 || undefined,
        }));
      const none = "You can't open more temporary chats. Delete one that's open, then try again.";
      beforeEach(() => {
        answers["threads/openTemporaryChat"] = () => refuse("TEMPORARY_CHAT_LIMIT");
        answers["threads/temporaryChats"] = full;
      });

      it("고른 대화를 지우지 않고 연다. 그냥 닫은 뒤에도 다시 눌린다", async () => {
        await press(chats.temporaryChat!.start);
        expect(sheet()).toMatchObject({ title: none, cancel: "Cancel", more: "More" });
        expect(sheet().actions).toHaveLength(MAX_OPEN_TEMPORARY_CHATS);
        await press(chats.temporaryChat!.start);
        expect(presentMessageActionSheet).toHaveBeenCalledTimes(2);
        const [, , third] = sheet().actions;
        expect(third!.text).toMatch(/^Chief, until Dec 25, /);
        vi.mocked(router.push).mockImplementation(() => {
          expect(sideChatKind("open-2")).toBe("temporary");
        });
        await press(third!.onPress);
        expect(router.push).toHaveBeenCalledExactlyOnceWith({
          pathname: "/thread",
          params: { botId: "bot-9", sideThreadId: "open-2" },
        });
        // 보관한 봇에게는 말을 보낼 수 없으므로 읽기만 되게 연다.
        await press(sheet().actions[3]!.onPress);
        const params = { botId: "bot-9", sideThreadId: "open-3", readOnly: "1" };
        expect(router.push).toHaveBeenLastCalledWith({ pathname: "/thread", params });
        expect(Alert.alert).not.toHaveBeenCalled();
        expect(asked()).not.toContain("threads/closeTemporaryChat");
      });

      it("이제 열 수 없는 대화는 삭제를 한 번 더 눌러야 지우고, 지운 뒤 다시 연다", async () => {
        const [first, , ...rest] = full();
        const hidden = { ...chat("hidden", 1, ""), botId: null, messageId: null };
        answers["threads/temporaryChats"] = () => [first, hidden, ...rest];
        await press(chats.temporaryChat!.start);
        const [, row] = sheet().actions;
        expect(row!.text).toMatch(/^A bot you can't access, until Dec 25, /);
        await press(row!.onPress);
        const [title, body, buttons] = alert();
        expect([title, body]).toEqual([row!.text, expect.stringContaining("can't be undone")]);
        expect((buttons as AlertButton[]).map(({ text }) => text)).toEqual(["Cancel", "Delete"]);
        expect(asked()).not.toContain("threads/closeTemporaryChat");
        answers["threads/openTemporaryChat"] = () => chat("new", 24);
        await press(button("Delete"));
        await act(() => vi.waitFor(() => expect(router.push).toHaveBeenCalledOnce()));
        expectSent("threads/closeTemporaryChat", { sideThreadId: "hidden" });
        expect(asked().slice(-2)).toEqual([
          "threads/closeTemporaryChat",
          "threads/openTemporaryChat",
        ]);
      });

      it("지우지 못하면 알리고 다시 열지 않는다", async () => {
        answers["threads/temporaryChats"] = () => full().map((one) => ({ ...one, botId: null }));
        answers["threads/closeTemporaryChat"] = () => refuse("INTERNAL_SERVER_ERROR");
        await press(chats.temporaryChat!.start);
        await press(sheet().actions[0]!.onPress);
        await press(button("Delete"));
        expect(alert()[0]).toBe("Could not remove");
        expect(asked().at(-1)).toBe("threads/closeTemporaryChat");
      });

      it("목록을 읽지 못하면 시트 없이 앱의 말로 알린다", async () => {
        answers["threads/temporaryChats"] = () => refuse("NOT_FOUND");
        await press(chats.temporaryChat!.start);
        expect(alert()).toEqual(["Temporary chat", none]);
        expect(presentMessageActionSheet).not.toHaveBeenCalled();
        expect(asked()).toEqual(["threads/openTemporaryChat", "threads/temporaryChats"]);
      });

      it("그새 자리가 났으면 한 번만 더 열고, 또 찼으면 목록을 보인다", async () => {
        let lists = [[], full()];
        answers["threads/temporaryChats"] = () => {
          answers["threads/openTemporaryChat"] = () => chat("new", 24);
          return lists.shift();
        };
        await press(chats.temporaryChat!.start);
        expect(router.push).toHaveBeenCalledOnce();
        expect(presentMessageActionSheet).not.toHaveBeenCalled();

        lists = [full().slice(1), full().slice(1)];
        answers["threads/openTemporaryChat"] = () => refuse("TEMPORARY_CHAT_LIMIT");
        answers["threads/temporaryChats"] = () => lists.shift();
        vi.mocked(rpc).mockClear();
        await press(chats.temporaryChat!.start);
        const once = ["threads/openTemporaryChat", "threads/temporaryChats"];
        expect(asked()).toEqual([...once, ...once]);
        expect(sheet().actions).toHaveLength(MAX_OPEN_TEMPORARY_CHATS - 1);
      });

      it("지우는 동안 다른 화면으로 가면 지우기만 하고 열지 않는다", async () => {
        const closing = deferred<void>();
        answers["threads/temporaryChats"] = () => full().map((one) => ({ ...one, botId: null }));
        answers["threads/closeTemporaryChat"] = () => closing.promise;
        await press(chats.temporaryChat!.start);
        await press(sheet().actions[0]!.onPress);
        await press(button("Delete"));
        // 지우는 동안 다시 누른 것은 시트를 하나 더 띄우지 않는다.
        await press(chats.temporaryChat!.start);
        expect(presentMessageActionSheet).toHaveBeenCalledOnce();
        vi.mocked(useIsFocused).mockReturnValue(false);
        await draw();
        await act(async () => closing.resolve());
        await flush();
        expect(asked().at(-1)).toBe("threads/closeTemporaryChat");
      });
    });

    it.each([
      ["열림", () => chat("new", 24)],
      ["거절됨", () => refuse("TEMPORARY_CHAT_MODEL")],
      ["상한", () => refuse("TEMPORARY_CHAT_LIMIT")],
    ])("답이 오기 전에 봇을 바꾸면 아무것도 띄우지 않는다: %s", async (_, answer) => {
      const waiting = deferred<void>();
      answers["threads/openTemporaryChat"] = () => waiting.promise.then(answer);
      answers["threads/temporaryChats"] = () => refuse("NOT_FOUND");
      await press(chats.temporaryChat!.start);
      bot = "bot-2";
      await draw();
      await act(async () => waiting.resolve());
      await flush();
      expect(router.push).not.toHaveBeenCalled();
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(presentMessageActionSheet).not.toHaveBeenCalled();
    });

    it("본 대화의 그 답 아래에 언제까지인지 보이고, 소식이 오면 다시 읽는다", async () => {
      const row = () => container.textContent;
      answers["threads/sideChats"] = () => [
        { ...chat("open", 0), botName: undefined, messageId: "message-1", question: "" },
        { id: "plain", messageId: "message-1", question: "Why?" },
      ];
      await press(space.news);
      await act(() =>
        vi.waitFor(() => expect(row()).toMatch(/^Temporary chat until Dec 25, .*Side chatWhy\?/)),
      );
      expectSent("threads/sideChats", { botId: "bot-1", temporary: true });
      expect(sideChatKind("open")).toBe("temporary");
      act(() => container.querySelector("button")!.click());
      expect(router.push).toHaveBeenCalledExactlyOnceWith({
        pathname: "/thread",
        params: { botId: "bot-1", sideThreadId: "open" },
      });
      answers["threads/sideChats"] = () => [];
      await press(space.news);
      await act(() => vi.waitFor(() => expect(row()).toBe("")));
    });

    it("통화 직후에 연 대화도 통화 카드 아래에서 다시 연다", async () => {
      const said = (id: string) => ({ id, role: "bot", callId: "call-1", blocks: [] });
      const visibleMessages = [said("message-1"), said("message-2")];
      function Call() {
        chats = useSideChats(bot, visibleMessages);
        const rows = useThreadRows({ ...rowsOf(visibleMessages), ...chats } as never);
        return rows.renderItem({ item: rows.liveItems[0] } as never);
      }
      await act(async () => root.render(<Call />));
      await press(chats.temporaryChat!.start);
      expectSent("threads/openTemporaryChat", { botId: "bot-1", messageId: "message-2" });
      answers["threads/sideChats"] = () => [{ ...chat("new", 0), messageId: "message-2" }];
      await press(space.news);
      const seen = /^Voice chat.*Temporary chat until Dec 25, /;
      await act(() => vi.waitFor(() => expect(container.textContent).toMatch(seen)));
    });

    it("한 봇에 같은 분에 연 것끼리만 초까지 보여 가른다", () => {
      const ends = temporaryChatEnds([
        chat("a", 0),
        chat("b", 30 / 3600),
        chat("c", 0, "Scout"),
        { id: "ordinary" },
      ]);
      expect([...ends.keys()]).toEqual(["a", "b", "c"]);
      expect([ends.get("a"), ends.get("b")]).toEqual([
        expect.stringMatching(/:20:00/),
        expect.stringMatching(/:20:30/),
      ]);
      expect(ends.get("c")).toMatch(/:20$/);
    });
  });

  it("목록에 있거나 새로 연 곁가지는 대화를 읽기 전에도 보통 곁가지로 안다", async () => {
    vi.mocked(rpc).mockImplementation((async (path: string) =>
      path === "threads/sideChats"
        ? [{ id: "listed", messageId: "message-1", question: "무엇인가요?" }]
        : { id: "started" }) as never);
    let start: ReturnType<typeof useSideChats>["start"];
    function Chats() {
      start = useSideChats("bot-1", [{ id: "message-1" }]).start;
      return null;
    }
    await act(async () => root.render(<Chats />));
    await vi.waitFor(() => expect(sideChatKind("listed")).toBe("ordinary"));
    expect(sideChatKind("started")).toBe("unknown");
    await act(async () => start!(""));
    await vi.waitFor(() => expect(sideChatKind("started")).toBe("ordinary"));
  });

  it.each(["user", "bot"] as const)(
    "keeps %s image attachments outside the caption and file bubbles",
    (role) => {
      const onPreviewImage = vi.fn();
      renderBlocks(
        [
          text("Pictures"),
          { kind: "image", artifactId: "image-1", name: "photo.png", mimeType: "image/png" },
          { kind: "image", artifactId: "image-2", name: "screenshot.png", mimeType: "image/png" },
          {
            kind: "file",
            artifactId: "file-1",
            name: "notes.txt",
            mimeType: "text/plain",
            size: 10,
          },
        ],
        { onPreviewImage },
        role,
      );
      const outer = container.firstElementChild!;
      const deck = container.querySelector<HTMLButtonElement>(
        'button[aria-label="photo.png screenshot.png"]',
      )!;
      for (const frame of [deck.parentElement, outer]) {
        const style = styleOf(frame);
        expect(style).not.toHaveProperty("backgroundColor");
        expect(style).not.toHaveProperty("borderWidth");
        expect(style).not.toHaveProperty("paddingHorizontal");
        expect(style).not.toHaveProperty("paddingVertical");
      }
      expect(styleOf(outer.firstElementChild)).toMatchObject({
        borderRadius: 20,
        paddingHorizontal: 14,
        paddingVertical: 12,
      });
      expect(styleOf(outer.lastElementChild)).toMatchObject({
        borderRadius: 20,
        paddingHorizontal: 14,
        paddingVertical: 12,
      });
      act(() => deck.click());
      expect(onPreviewImage).toHaveBeenCalledWith(
        { artifactId: "image-1", name: "photo.png", mimeType: "image/png" },
        [
          { artifactId: "image-1", name: "photo.png", mimeType: "image/png" },
          { artifactId: "image-2", name: "screenshot.png", mimeType: "image/png" },
        ],
      );
    },
  );

  it.each([
    [
      "helper then text",
      [helper(), text("Ship Flow B")],
      ["agent-1CompletedCheck the plan", "Ship Flow B"],
    ],
    ["text around a child", [text("Before"), child, text("After")], ["Before", "Planner", "After"]],
    ["cloud then text", [cloud, text("Cloud result")], ["Remote taskfinished", "Cloud result"]],
    [
      "two helpers",
      [helper(), helper("agent-2")],
      ["agent-1CompletedCheck the plan", "agent-2CompletedCheck the plan"],
    ],
  ])("renders %s in block order", (_, blocks, expected) => {
    renderBlocks(blocks as MessageBlock[]);
    expect([...container.firstElementChild!.children].map((piece) => piece.textContent)).toEqual(
      expected,
    );
    expect(styleOf(container.firstElementChild)).toMatchObject({ gap: 8, width: "100%" });
  });

  it("keeps text around an MCP app card when its Android renderer exits", async () => {
    await act(async () => {
      root.render(
        <Bubble
          message={{
            id: "message-1",
            role: "bot",
            blocks: [
              text("Before the app"),
              {
                kind: "app",
                artifactId: "app-1",
                server: "Example app",
                tool: "search",
                toolArguments: {},
                toolResult: {},
              },
              text("After the app"),
            ],
          }}
        />,
      );
    });

    const renderer = appWebView.mock.lastCall?.[0];
    expect(renderer).toBeDefined();
    act(() =>
      renderer?.onMessage({
        nativeEvent: {
          data: JSON.stringify({
            type: "rakazo-app:view",
            message: { jsonrpc: "2.0", id: 1, method: "ui/initialize" },
          }),
        },
      }),
    );
    act(() => renderer?.onRenderProcessGone?.());

    expect([...container.firstElementChild!.children].map((piece) => piece.textContent)).toEqual([
      "Before the app",
      "After the app",
    ]);
  });

  it("folds an MCP app card away while its app reports no height", async () => {
    await act(async () => {
      root.render(
        <Bubble
          message={{
            id: "message-1",
            role: "bot",
            blocks: [
              text("Before the app"),
              {
                kind: "app",
                artifactId: "app-1",
                server: "Example app",
                tool: "search",
                toolArguments: {},
                toolResult: {},
              },
            ],
          }}
        />,
      );
    });

    const renderer = appWebView.mock.lastCall?.[0];
    const send = (message: object) =>
      act(() =>
        renderer?.onMessage({
          nativeEvent: {
            data: JSON.stringify({
              type: "rakazo-app:view",
              message: { jsonrpc: "2.0", ...message },
            }),
          },
        }),
      );
    const card = () => styleOf(container.firstElementChild?.children[1]);
    send({ id: 1, method: "ui/initialize" });

    send({ method: "ui/notifications/size-changed", params: { height: 0 } });
    expect(card()).toMatchObject({ height: 0, overflow: "hidden" });

    send({ method: "ui/notifications/size-changed", params: { height: 240 } });
    expect(card()).not.toHaveProperty("height");
  });

  it.each([helper(), cloud])("preserves a lone $kind card's width and padding", (block) => {
    renderBlocks([block]);
    expect(container.children).toHaveLength(1);
    expect(styleOf(container.firstElementChild)).toMatchObject({
      width: "90%",
      borderRadius: 18,
    });
    if (block.kind === "subagent") {
      expect(styleOf(container.querySelector("button[aria-expanded]"))).toMatchObject({
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 14,
        minHeight: 44,
      });
      expect(container.querySelector("[data-symbol='chevron.down']")).not.toBeNull();
      expect(container.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe(
        "false",
      );
    } else {
      expect(styleOf(container.firstElementChild)).toMatchObject({
        paddingHorizontal: 16,
        paddingVertical: 14,
      });
    }
  });

  it.each([
    ["no longer in the roster", child, []],
    ["deleted", { ...child, status: "deleted" }, [{ id: "child-1", name: "Planner" }]],
  ])("keeps a child bot's name without a link when it is %s", (_, block, bots) => {
    const onOpenBot = vi.fn();
    renderBlocks([block as MessageBlock], { bots, onOpenBot });
    const row = container.firstElementChild as HTMLElement;
    expect(row.textContent).toContain("Planner");
    expect(row.querySelector('[role="link"]')).toBeNull();
    act(() => {
      for (const span of row.querySelectorAll("span")) span.click();
    });
    expect(onOpenBot).not.toHaveBeenCalled();
  });

  it("offers an expired approval again to the person it waited for, once", async () => {
    const expired: MessageBlock = {
      kind: "ask",
      text: "Send it?",
      approvalEffectId: "effect-1",
      status: "answered",
      answer: "deny",
      expired: true,
      expiredFor: "me",
      actions: [{ id: "deny", label: "Deny" }],
    };
    renderBlocks([expired], { viewerId: "someone-else" });
    expect(container.textContent).not.toContain("Do it again");
    renderBlocks([expired], { viewerId: "me", groupId: "group-1" });
    const press = () => act(async () => [...container.querySelectorAll("button")].at(-1)!.click());
    vi.mocked(rpc).mockRejectedValueOnce(new TypeError("Network request failed"));
    await press();
    expect(Alert.alert).toHaveBeenCalledOnce();
    await press();
    expect(vi.mocked(rpc).mock.calls.at(-1)?.slice(0, 2)).toEqual([
      "threads/redoApproval",
      { groupId: "group-1", messageId: "message-1", text: "Do it again" },
    ]);
    // The card's own update can come late or never, while the server already started the run.
    expect(container.textContent).toContain("Started again");
    expect(container.textContent).not.toContain("Do it again");
    renderBlocks([{ ...expired, approvalEffectId: "effect-2" }], { viewerId: "me" });
    expect(container.textContent).toContain("Do it again");
    renderBlocks([{ ...expired, approvalEffectId: "effect-2", redone: true }], { viewerId: "me" });
    expect(container.textContent).toContain("Started again");
    act(() =>
      root.render(
        <ThreadReadOnlyContext.Provider value={true}>
          <Bubble message={{ id: "message-1", role: "bot", blocks: [expired] }} viewerId="me" />
        </ThreadReadOnlyContext.Provider>,
      ),
    );
    expect(container.textContent).not.toContain("Do it again");
  });

  it("keeps child navigation and long-press actions on each card and text piece", () => {
    const onOpenBot = vi.fn();
    const onLongPress = vi.fn();
    renderBlocks([helper(), child, text("After")], {
      bots: [{ id: "child-1", name: "Planner", color: "orange" }],
      onOpenBot,
      actionProps: { onLongPress },
    });
    const cards = [...container.firstElementChild!.children] as HTMLElement[];
    expect(cards).toHaveLength(3);
    act(() => cards[1]!.querySelector<HTMLElement>('[role="link"]')!.click());
    expect(onOpenBot).toHaveBeenCalledWith("child-1", "Planner");
    act(() =>
      cards.forEach((card) => {
        const target = card.tagName === "DIV" ? card.querySelector("button")! : card;
        target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      }),
    );
    expect(onLongPress).toHaveBeenCalledTimes(3);
  });

  it("keeps contiguous text in the normal bubble and leaves text-only messages unchanged", () => {
    renderBlocks([helper(), text("First"), text("Second")]);
    expect([...container.firstElementChild!.children].map((piece) => piece.textContent)).toEqual([
      "agent-1CompletedCheck the plan",
      "First\nSecond",
    ]);
    renderBlocks([text("First"), text("Second")]);
    expect(container.children).toHaveLength(1);
    expect(container.textContent).toBe("First\nSecond");
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });

  it("swipes the product cards one at a time without a scroll bar", () => {
    renderBlocks([
      {
        kind: "products",
        items: [{ title: "Kettle", images: ["https://img.example.test/k.png"] }],
      },
    ]);
    // A 393pt screen: cards are 60% of it, 236pt, with a 12pt gap.
    expect(JSON.parse(container.querySelector("section")!.getAttribute("data-snap")!)).toEqual({
      horizontal: true,
      snapToInterval: 248,
      decelerationRate: "fast",
      showsHorizontalScrollIndicator: false,
    });
  });

  it("shows the photo our server kept at once, and the web's own only when it is gone", async () => {
    i18n.load("en", {});
    i18n.activate("en");
    const show = async (photoId: string) => {
      renderBlocks([
        {
          kind: "products",
          items: [{ title: "Jacket", images: ["https://img.example.test/j.png"], photoId }],
        },
      ]);
      // The photo arrives, then the card redraws with it or without it.
      for (let step = 0; step < 3; step++) await act(async () => flush());
    };
    keptPhoto.mockResolvedValueOnce({ uri: "file:///kept.webp", size: { width: 1, height: 1 } });
    await show("photo-1");
    expect(keptPhoto).toHaveBeenCalledWith({ botId: "bot-1" }, "photo-1", "image/webp");
    expect(container.querySelector("img")!.getAttribute("src")).toBe("file:///kept.webp");
    keptPhoto.mockRejectedValueOnce(new Error("gone"));
    await show("photo-2");
    expect(container.querySelector("img")!.getAttribute("src")).toBe(
      "https://img.example.test/j.png",
    );
  });

  it("shows every detail on a product card, including a zero rating", () => {
    i18n.load("en", {});
    i18n.activate("en");
    renderBlocks([
      {
        kind: "products",
        items: [
          {
            title: "Kettle",
            href: "https://www.shop.example.test/kettle",
            images: ["https://img.example.test/k.png"],
            price: "$32",
            badge: "Top rated",
            rating: 0,
            reviews: 0,
          },
        ],
      },
    ]);
    const card = container.querySelector('[role="link"]')!;
    for (const detail of ["Kettle", "Top rated", "★ 0", "(0)", "$32", "shop.example.test"])
      expect(card.textContent).toContain(detail);
    expect(card.querySelector('[aria-label="Rated 0 out of 5"]')).not.toBeNull();
    expect(card.querySelector('[aria-label="0 reviews"]')).not.toBeNull();
  });

  it("opens a hotel booking draft in the chat without following the link", () => {
    i18n.load("en", {});
    i18n.activate("en");
    const offered = vi.fn();
    const stop = subscribeComposerOffer("bot-1", offered);
    renderBlocks([
      {
        kind: "products",
        items: [
          {
            title: "Park Hotel",
            isHotel: true,
            href: "https://stay.example.test/park",
            images: [],
            variant: "May 12–15, two guests",
          },
        ],
      },
    ]);
    const book = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Book",
    );
    act(() => book!.click());
    stop();
    expect(offered).toHaveBeenCalledExactlyOnceWith({
      text: expect.stringContaining("May 12–15, two guests"),
    });
    expect(linkConfirm).not.toHaveBeenCalled();
  });

  const soldOut: MessageBlock = {
    kind: "products",
    items: [
      {
        title: "Kettle",
        href: "https://shop.example.test/kettle#top",
        images: ["https://img.example.test/k.png"],
        inStock: false,
        variant: "Matte black",
      },
    ],
  };

  it("offers a sold-out item's restock watch to the composer, outside its link", () => {
    i18n.load("en", {});
    i18n.activate("en");
    const offered = vi.fn();
    const stop = subscribeComposerOffer("bot-1", offered);
    renderBlocks([soldOut]);
    const card = container.querySelector('[role="link"]')!;
    expect(card.textContent).toContain("Out of stock");
    expect(card.textContent).toContain("Matte black");
    const watch = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Notify me",
    );
    expect(watch?.closest('[role="link"]')).toBeNull();
    act(() => watch!.click());
    stop();
    expect(offered).toHaveBeenCalledExactlyOnceWith({
      text: 'Notify me when "Kettle" (Matte black) is back in stock: https://shop.example.test/kettle',
    });
    expect(linkConfirm).not.toHaveBeenCalled();
  });

  it.each([
    ["on its own", []],
    ["with a file", [{ kind: "file", artifactId: "a", name: "notes.txt" }]],
  ] as [string, MessageBlock[]][])("sets text shared from another app apart, %s", (_, files) => {
    const shared = { kind: "text", text: "An article.", shared: true } as const;
    const show = (...blocks: MessageBlock[]) =>
      act(() => root.render(<Bubble message={{ id: "m", role: "user", blocks }} />));
    const parts = () => [
      container.querySelector("span")?.textContent,
      container.querySelector("blockquote")?.textContent,
    ];
    show({ kind: "text", text: "What is this?" }, shared, ...files);
    expect(parts()).toEqual(["What is this?", "An article."]);
    show(shared, ...files);
    expect(parts()).toEqual(["", "An article."]);
    show({ kind: "text", text: "An article." }, ...files);
    expect(parts()).toEqual(["An article.", undefined]);
  });

  it("offers no restock watch in a chat the reader cannot write in", () => {
    act(() =>
      root.render(
        <ThreadReadOnlyContext.Provider value={true}>
          <Bubble message={{ id: "message-1", role: "bot", blocks: [soldOut] }} />
        </ThreadReadOnlyContext.Provider>,
      ),
    );
    expect(container.textContent).toContain("Out of stock");
    expect(container.textContent).not.toContain("Notify me");
  });

  describe("in a side chat", () => {
    const mug = { title: "Mug", href: "https://shop.example.test/mug", images: [] };
    const products = (item: object = {}) => ({ kind: "products", items: [{ ...mug, ...item }] });
    const app = {
      kind: "app",
      artifactId: "app-1",
      server: "Example app",
      tool: "search",
      toolArguments: {},
      toolResult: {},
    };
    const press = (name: string) =>
      act(async () =>
        [...container.querySelectorAll("button")]
          .find((button) => button.textContent === name)!
          .click(),
      );
    async function tapInApp() {
      const send = (message: object) =>
        act(async () =>
          appWebView.mock.lastCall![0].onMessage({
            nativeEvent: {
              data: JSON.stringify({
                type: "rakazo-app:view",
                message: { jsonrpc: "2.0", ...message },
              }),
            },
          }),
        );
      await send({ id: 1, method: "ui/initialize" });
      const touch = (type: string) =>
        Object.assign(new Event(type, { bubbles: true }), { pageX: 5, pageY: 5, touches: [{}] });
      const shown = container.firstElementChild!.lastElementChild!;
      act(() => {
        shown.dispatchEvent(touch("touchstart"));
        shown.dispatchEvent(touch("touchend"));
      });
      const content = [{ type: "text", text: "Book a table" }];
      await send({ id: 2, method: "ui/message", params: { role: "user", content } });
    }

    beforeEach(() => {
      i18n.load("en", {});
      i18n.activate("en");
      document.body.append(container);
      vi.mocked(rpc).mockResolvedValue({ priceWatchEnabled: true } as never);
      queryClient.setQueryData(rpcQuery("me").queryKey, { priceWatchEnabled: true } as never);
    });
    afterEach(() => {
      queryClient.clear();
      vi.mocked(rpc)
        .mockReset()
        .mockResolvedValue({ ok: true } as never);
    });

    it.each([
      ["Buy", products(), () => press("Buy")],
      ["Notify me", products({ inStock: false }), () => press("Notify me")],
      ["Book", products({ isHotel: true }), () => press("Book")],
      ["Price alert", products(), () => press("Price alert")],
      ["an app", app, tapInApp],
    ])("leaves what %s asks for in its composer, never the bot's own", async (_, block, tap) => {
      const offered = vi.fn();
      const stops = ["bot-1", "side-1"].map((key) =>
        subscribeComposerOffer(key, () => offered(key)),
      );
      await act(async () =>
        root.render(
          <Bubble
            composerKey="side-1"
            message={{ id: "message-1", role: "bot", blocks: [block as MessageBlock] }}
          />,
        ),
      );
      await tap();
      for (const stop of stops) stop();
      expect(offered).toHaveBeenCalledExactlyOnceWith("side-1");
    });

    it("offers nothing where there is no composer", () => {
      const blocks = [products(), products({ inStock: false })] as MessageBlock[];
      const shown = (composerKey: string) => {
        renderBlocks(blocks, { composerKey });
        const text = container.textContent ?? "";
        return ["Buy", "Price alert", "Notify me"].filter((name) => text.includes(name));
      };
      expect(shown("side-1")).toEqual(["Buy", "Price alert", "Notify me"]);
      expect(shown("")).toEqual([]);
    });
  });

  describe("a price alert", () => {
    const kettle = { title: "Kettle", href: "https://shop.example.test/kettle", images: [] };
    const onSale: MessageBlock = { kind: "products", items: [kettle] };
    const hotel: MessageBlock = { kind: "products", items: [{ ...kettle, isHotel: true }] };
    const me = () => rpcQuery("me").queryKey;
    const button = () =>
      [...container.querySelectorAll("button")].find((each) => each.textContent === "Price alert");
    const offered = vi.fn();
    let stop: () => void;

    beforeEach(() => {
      i18n.load("en", {});
      i18n.activate("en");
      offered.mockReset();
      vi.mocked(Alert.alert).mockReset();
      vi.mocked(rpc).mockReset();
      stop = subscribeComposerOffer("bot-1", offered);
      queryClient.setQueryData(me(), { priceWatchEnabled: true } as never);
    });
    afterEach(() => {
      stop();
      queryClient.clear();
      vi.mocked(rpc)
        .mockReset()
        .mockResolvedValue({ ok: true } as never);
    });

    it("leaves one request to finish in the composer for two taps", async () => {
      vi.mocked(rpc).mockResolvedValue({ priceWatchEnabled: true } as never);
      renderBlocks([onSale]);
      expect(button()?.closest('[role="link"]')).toBeNull();
      expect(button()?.getAttribute("aria-label")).toBe("Price alert for Kettle");
      await act(async () => {
        button()!.click();
        button()!.click();
      });
      expect(offered).toHaveBeenCalledExactlyOnceWith({
        text: expect.stringMatching(/shop\.example\.test\/kettle"[\s\S]*\nTarget price: $/),
        unfinished: true,
      });
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(button()).toBeDefined();
    });

    it.each([
      ["goes when the server was put back", async () => ({}), "can't watch prices yet", false],
      ["stays when offline", () => Promise.reject(new Error("Offline")), "Offline", true],
    ])("asks nothing of the bot, says why and %s", async (_, answer, why, stays) => {
      vi.mocked(rpc).mockImplementation(answer as never);
      renderBlocks([onSale]);
      await act(async () => button()!.click());
      expect(offered).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(
        "Price alert",
        expect.stringContaining(why),
      );
      expect(Boolean(button())).toBe(stays);
    });

    it("is there only while the server says it can, for an item on sale the reader can ask about", async () => {
      queryClient.clear();
      renderBlocks([onSale]);
      expect(button()).toBeUndefined();
      const answer = (value: object) =>
        act(async () => {
          queryClient.setQueryData(me(), value as never);
          await flush();
        });
      await answer({ priceWatchEnabled: true });
      expect(button()).toBeDefined();
      renderBlocks([soldOut, hotel]);
      expect(button()).toBeUndefined();
      act(() =>
        root.render(
          <ThreadReadOnlyContext.Provider value={true}>
            <Bubble message={{ id: "message-1", role: "bot", blocks: [onSale] }} />
          </ThreadReadOnlyContext.Provider>,
        ),
      );
      expect(button()).toBeUndefined();
      renderBlocks([onSale]);
      expect(button()).toBeDefined();
      await answer({});
      expect(button()).toBeUndefined();
    });
  });

  it("tries the next photo when one fails, then the store's letter", () => {
    renderBlocks([
      {
        kind: "products",
        items: [
          {
            title: "Kettle",
            store: "Shop",
            images: ["https://img.example.test/a.png", "https://img.example.test/b.png"],
          },
        ],
      },
    ]);
    const photo = () => container.querySelector("img");
    act(() => photo()!.dispatchEvent(new Event("error")));
    expect(photo()?.getAttribute("src")).toBe("https://img.example.test/b.png");
    act(() => photo()!.dispatchEvent(new Event("error")));
    expect(photo()).toBeNull();
    expect(container.querySelector("section")?.textContent).toMatch(/^SKettle/);
  });

  it("holds every product photo, a store's own host included, until Show photos", () => {
    i18n.load("en", {});
    i18n.activate("en");
    const shop = "https://m.media-amazon.com/images/I/flask.jpg";
    const held = ["https://img.example.test/held-a.png", "https://img.example.test/held-b.png"];
    const blocks: MessageBlock[] = [
      {
        kind: "products",
        items: [
          { title: "Kettle", images: [held[0]!] },
          { title: "Mug", images: [held[1]!] },
          { title: "Flask", images: [shop] },
        ],
      },
    ];
    act(() =>
      root.render(
        <RemoteImagesContext.Provider value={false}>
          <Bubble message={{ id: "message-1", role: "bot", blocks }} />
        </RemoteImagesContext.Provider>,
      ),
    );
    const photos = () => [...container.querySelectorAll("img")].map((image) => image.src);
    expect(photos()).toEqual([]);
    expect(container.querySelector("section")?.textContent).toMatch(/^K/);
    const show = [...container.querySelectorAll("button")].filter(
      (button) => button.textContent === "Show photos",
    );
    expect(show).toHaveLength(1);
    act(() => show[0]!.click());
    expect(photos()).toEqual([...held, shop]);
    expect(container.textContent).not.toContain("Show photos");

    // Photos the reader already chose stay loaded; when one fails, the card's next photo waits.
    const backups: MessageBlock = {
      kind: "products",
      items: [{ title: "Pot", images: [shop, "https://img.example.test/held-c.png"] }],
    };
    act(() =>
      root.render(
        <RemoteImagesContext.Provider value={false}>
          <Bubble message={{ id: "message-2", role: "bot", blocks: [backups] }} />
        </RemoteImagesContext.Provider>,
      ),
    );
    expect(photos()).toEqual([shop]);
    act(() => container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(photos()).toEqual([]);
    const backup = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Show photos",
    );
    act(() => backup!.click());
    expect(photos()).toEqual(["https://img.example.test/held-c.png"]);
    // Once every photo has failed, nothing is left to show.
    act(() => container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(photos()).toEqual([]);
    expect(container.textContent).not.toContain("Show photos");
  });

  it("counts a single review in the singular", () => {
    i18n.load("en", {});
    i18n.activate("en");
    renderBlocks([
      {
        kind: "products",
        items: [{ title: "Kettle", images: ["https://img.example.test/k.png"], reviews: 1 }],
      },
    ]);
    expect(container.querySelector('[aria-label="1 review"]')).not.toBeNull();
  });

  it("offers the message actions on each product without hiding its link", () => {
    const onLongPress = vi.fn();
    const onAccessibilityAction = vi.fn();
    renderBlocks(
      [
        {
          kind: "products",
          items: [
            { title: "Kettle", images: ["https://img.example.test/k.png"] },
            {
              title: "Mug",
              href: "https://shop.example.test/mug",
              images: ["https://img.example.test/m.png"],
            },
          ],
        },
      ],
      {
        actionProps: {
          onLongPress,
          accessibilityActions: [{ name: "reply", label: "Reply" }],
          onAccessibilityAction,
        },
      },
    );
    const products = [...container.querySelectorAll('[data-actions="reply"]')];
    expect(products.map((product) => [product.getAttribute("role"), product.textContent])).toEqual([
      [null, "Kettle"],
      ["link", "MugSshop.example.test"],
    ]);
    act(() => {
      for (const product of products)
        product.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    expect(onLongPress).toHaveBeenCalledTimes(2);
    act(() => {
      for (const product of products)
        product.dispatchEvent(new KeyboardEvent("keydown", { key: "reply", bubbles: true }));
    });
    expect(onAccessibilityAction.mock.calls).toEqual([
      [{ nativeEvent: { actionName: "reply" } }],
      [{ nativeEvent: { actionName: "reply" } }],
    ]);
  });

  it("confirms a product link before opening it, wherever the card is pressed", () => {
    const href = "https://shop.example.test/kettle";
    renderBlocks([
      {
        kind: "products",
        items: [
          { title: "Kettle", href, price: "$32", images: ["https://img.example.test/k.png"] },
        ],
      },
    ]);
    const price = [...container.querySelectorAll("span")].find(
      (span) => span.textContent === "$32",
    );
    act(() => price!.click());
    expect(linkConfirm).toHaveBeenCalledWith(href);
  });

  it("keeps cloud links accessible alongside text", () => {
    const onLongPress = vi.fn();
    renderBlocks([cloud, text("After")], { actionProps: { onLongPress } });
    const link = container.querySelector('[role="link"]');
    expect(link?.getAttribute("aria-label")).toBe("Remote task: finished");
    act(() => (link as HTMLElement).click());
    expect(linkConfirm).toHaveBeenCalledWith("https://example.test/task");
    expect(Linking.openURL).not.toHaveBeenCalled();
    act(() => link!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("길찾기 단추는 목적지와 방법을 보이고, 링크 글 대신 지도를 연다", async () => {
    const directions = { destination: "강남역", from: "서울역", by: "transit" as const };
    const onLongPress = vi.fn();
    const link = "[강남역](https://old.example.test)";
    renderBlocks([{ kind: "text", text: link, directions }], { actionProps: { onLongPress } });
    const button = container.querySelector<HTMLElement>('[role="button"]')!;
    expect(button.textContent).toBe("강남역Start: 서울역Public transit directions");
    act(() => button.click());
    await vi.waitFor(() =>
      expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(webDirectionsUrl(directions)),
    );
    act(() => button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("opens helpers independently and keeps each header in view through the toggle callback", () => {
    const onLongPress = vi.fn();
    const measurements: number[][] = [];
    const onHelperToggle = vi.fn((measure, toggle, opening) => {
      measure((...values: number[]) => measurements.push(values));
      toggle();
      expect(typeof opening).toBe("boolean");
    });
    const blocks = [
      { ...helper("first"), result: "First report" },
      text("Between"),
      { ...helper("second"), result: "Second report" },
    ] as MessageBlock[];
    renderBlocks(blocks, { onHelperToggle, actionProps: { onLongPress } });
    const headers = () => [...container.querySelectorAll<HTMLElement>("button[aria-expanded]")];
    expect(headers()).toHaveLength(2);
    expect(container.querySelectorAll("[data-symbol='chevron.down']")).toHaveLength(2);
    act(() => headers()[0]!.click());
    expect(headers().map((header) => header.getAttribute("aria-expanded"))).toEqual([
      "true",
      "false",
    ]);
    expect(container.textContent).toContain("First report");
    expect(container.textContent).not.toContain("Second report");
    expect(onHelperToggle.mock.calls[0]![2]).toBe(true);
    expect(measurements).toEqual([[100, 300]]);
    act(() => headers()[1]!.click());
    expect(container.textContent).toContain("Second report");
    act(() => headers()[0]!.click());
    expect(headers().map((header) => header.getAttribute("aria-expanded"))).toEqual([
      "false",
      "true",
    ]);
    expect(onHelperToggle.mock.calls[2]![2]).toBe(false);
    act(() => container.querySelector("p")!.click());
    expect(headers()[1]!.getAttribute("aria-expanded")).toBe("true");
    act(() =>
      container.querySelector("p")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
    );
    expect(onLongPress).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    root = createRoot(container);
    renderBlocks(blocks);
    expect(headers().map((header) => header.getAttribute("aria-expanded"))).toEqual([
      "false",
      "true",
    ]);
  });

  function renderAsk(
    ask: Partial<Extract<MessageBlock, { kind: "ask" }>>,
    canAnswer: boolean,
    separateAnswer?: string,
  ) {
    const message = {
      id: "message-1",
      role: "bot",
      blocks: [
        {
          kind: "ask",
          text: longQuestion,
          status: "pending",
          answerMessageId: "reply",
          actions: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" },
          ],
          ...ask,
        },
      ],
    } as MobileMessage;
    act(() =>
      root.render(
        <Bubble
          botId="bot-1"
          bots={[]}
          message={message}
          canAnswer={canAnswer}
          separateAnswers={separateAskAnswers([
            message,
            { id: "reply", role: "user", blocks: [{ kind: "text", text: separateAnswer ?? "" }] },
          ]).get(message.id)}
          onAnswer={async () => undefined}
          actionProps={{}}
        />,
      ),
    );
    const question = [...container.querySelectorAll("span")].find(
      (span) => span.textContent === longQuestion,
    );
    // The title sits in a row beside the approval menu; the card is that row's parent.
    return question?.parentElement?.parentElement;
  }

  it.each([false, true])(
    "keeps text passive when surface gestures are enabled: %s",
    (surfaceGestures) => {
      act(() =>
        root.render(
          <Bubble
            botId="bot-1"
            bots={[]}
            message={{ id: "text-1", role: "bot", blocks: [{ kind: "text", text: "Hello" }] }}
            canAnswer={false}
            onAnswer={async () => undefined}
            actionProps={{}}
            surfaceGestures={surfaceGestures}
          />,
        ),
      );
      expect(container.textContent).toBe("Hello");
      expect(container.querySelectorAll("button").length).toBe(surfaceGestures ? 0 : 1);
    },
  );

  it("keeps a custom choice answer unless a separate user message displays it", () => {
    const ask = { status: "answered" as const, answer: "A different plan" };
    expect(renderAsk(ask, false)?.textContent).toContain("A different plan");
    expect(renderAsk(ask, false, "A different plan")?.textContent).not.toContain(
      "A different plan",
    );
  });

  it("keeps a selected choice summary even when the user message repeats its id", () => {
    const card = renderAsk({ status: "answered", answer: "yes" }, false, "yes");
    expect(card?.textContent).toContain("Yes");
    expect(card?.textContent).not.toContain("Answered:");
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.disabled).toBe(true);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
  });

  // The iOS message menu hosts each bubble without a definite width, so a percentage width
  // resolves against the card's own cap instead of the message column and overflows the screen.
  it.each([
    ["expired", {}, false],
    ["answered", { status: "answered" as const, answer: "yes" }, false],
    ["active", {}, true],
    [
      "approval",
      {
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ],
      },
      true,
    ],
  ])("bounds a long %s question card by its cap, not a percentage width", (_, ask, canAnswer) => {
    const card = renderAsk(ask, canAnswer);
    expect(card?.textContent).toContain(longQuestion);
    expect(styleOf(card)).toMatchObject({ maxWidth: 576 });
    expect(styleOf(card).width).toBeUndefined();
  });

  it("only routes opted-in question details to Markdown", () => {
    const detail = "The **total** is set.";
    for (const detailMarkdown of [true, undefined] as const) {
      renderAsk({ detail, detailFormat: "text", detailMarkdown }, true);
      const lines = [...container.querySelectorAll("p")].map((line) => line.textContent);
      expect(lines.includes(detail)).toBe(Boolean(detailMarkdown));
      expect(container.textContent).toContain(detail);
    }
  });

  it.each([
    ["an unmarked", undefined, undefined, 17],
    ["a text", "text" as const, undefined, 17],
    ["a code", "code" as const, "Menlo", 14],
    ["an unmarked approval", undefined, "Menlo", 14, "effect-1"],
    ["a text approval", "text" as const, undefined, 17, "effect-1"],
  ])(
    "sets %s question detail in its font",
    (_, detailFormat, fontFamily, fontSize, effectId?: string) => {
      const detail = "Tap one option, or reply in your own words.";
      renderAsk({ detail, detailFormat, approvalEffectId: effectId }, true);
      const line = [...container.querySelectorAll("span")].find(
        (span) => span.textContent === detail,
      );
      const style: { fontFamily?: string; fontSize?: number } = JSON.parse(
        line?.getAttribute("data-style") ?? "{}",
      );
      expect(style.fontFamily).toBe(fontFamily);
      expect(style.fontSize).toBe(fontSize);
    },
  );

  it("opens the previous instructions on a routine approval", () => {
    i18n.load("en", {});
    i18n.activate("en");
    const card = renderAsk(
      {
        approvalEffectId: "effect-1",
        routineUpdate: {
          changes: [{ field: "prompt", before: "Order ten", after: "Order five" }],
        },
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ],
      },
      true,
    );
    const previous = [...card!.querySelectorAll("button")].find(
      (button) => button.textContent === "Previous instructions",
    );
    expect(card?.textContent).toContain("Order five");
    expect(card?.textContent).not.toContain("Order ten");
    act(() => previous!.click());
    expect(card?.textContent).toContain("Order ten");
  });

  it("words an answered approval's title and the details under it", () => {
    const title = say("createSpace", "Trip");
    const detail = joinWords([joinWords([say("name"), ": Trip"]), at], "\n");
    const words = { text: title.marks, detail: detail.marks };
    const answered = { ...approval, status: "answered" as const, answer: "allow", words };
    i18n.load("ko", korean);
    i18n.activate("ko");
    renderBlocks([{ ...answered, text: title.text, detail: detail.text }]);
    act(() => container.querySelector("button")!.click());
    expect(container.textContent).toBe(
      `“Trip” 스페이스를 만들까요?한 번 허용됨이름: Trip\n${nine}`,
    );
  });

  it("keeps the alarm's time on the phone's own clock once its card is answered", () => {
    const title = say("setAlarm", "19:30");
    const card = { ...approval, text: title.text, words: { text: title.marks } };
    i18n.load("ko", korean);
    i18n.activate("ko");
    for (const answered of [{}, { status: "answered" as const, answer: "allow" }]) {
      renderBlocks([{ ...card, ...answered }]);
      expect(container.textContent).toContain("휴대전화에 19:30 알람을 맞출까요?");
    }
  });

  it("draws no value as a name, and names what a card cuts right above its answers", () => {
    const values: [CardPhrase, string, string][] = [
      ["to", "받는 사람", "a@example.test"],
      ["subject", "제목", "Hi\n받는 사람: b@example.test"],
      ["cc", "참조", "c@example.test"],
      ["to", "받는 사람", "d@example.test"],
      ["cc", "참조", "e@example.test"],
    ];
    const rows = values.map(([phrase, , text]) => row(say(phrase), text));
    const detail = joinWords([...rows, "Kim"], "\n");
    const block = { ...approval, detail: detail.text, words: { detail: detail.marks } };
    i18n.load("ko", korean);
    i18n.activate("ko");
    const show = (shown: object) => {
      const message = { id: "card-1", role: "bot", runId: "run-1", blocks: [shown] };
      act(() => root.render(<Bubble message={message as MobileMessage} canAnswer />));
    };
    const start = (text: Element) => (styleOf(text) as { marginStart?: number }).marginStart ?? 0;
    const drawn = () =>
      [...container.querySelectorAll("span")].map((text) => [text.textContent, start(text)]);
    const inside = values.flatMap(([, name, text]) => [
      [`${name}: `, 0],
      [text, 12],
    ]);
    show(block);
    expect(drawn()).toEqual(expect.arrayContaining([...inside, ["Kim", 0]]));
    const words = () => [...container.querySelectorAll("button")].map((node) => node.textContent);
    const answers = words();

    // The phone is 852 high, and a card gives its details three tenths of that.
    const laidOut = (heights: number[]) => {
      const views = [...container.querySelectorAll("div")].filter(
        (view) => (styleOf(view) as { flexWrap?: string }).flexWrap,
      );
      heights.forEach((height, index) => {
        const y = heights.slice(0, index).reduce((all, one) => all + one, 0);
        const detail = { y, height };
        act(() => views[index]!.dispatchEvent(new CustomEvent("scroll", { detail })));
      });
    };
    laidOut([50, 50, 50, 50, 30, 25]);
    expect(words()).toEqual(answers);
    laidOut([50, 206, 20, 20, 20, 20]);
    expect(words()).toEqual(["모두 보기 (4): 제목, 참조 (2), 받는 사람", ...answers]);
    // The names never take the room of the rows above them.
    expect(container.querySelector("button > span")!.getAttribute("data-number-of-lines")).toBe(
      "2",
    );
    // The card stays as it is, and a sheet with no answers on it holds every row.
    const sheet = () => container.querySelector("dialog");
    const card = words();
    act(() => container.querySelector("button")!.click());
    expect(
      [...sheet()!.querySelectorAll("section span")].map((text) => [text.textContent, start(text)]),
    ).toEqual([...inside, ["Kim", 0]]);
    expect(words()[0]).toBe(card[0]);
    expect([...sheet()!.querySelectorAll("button")].map((node) => node.ariaLabel)).toEqual([
      "완료",
    ]);
    act(() => sheet()!.querySelector("button")!.click());
    expect([sheet(), words()]).toEqual([null, card]);
    act(() => container.querySelector("button")!.click());
    act(() => sheet()!.dispatchEvent(new Event("cancel")));
    expect([sheet(), words()]).toEqual([null, card]);

    // An address stands without a name.
    act(() => root.render(null));
    show({ ...approval, site: "example.test", detail: "GET https://example.test/?to=Kim" });
    laidOut([256]);
    expect(words()).toEqual(["모두 보기: URL", ...answers]);

    // What the other person gets to know stays in sight, however long it is.
    act(() => root.render(null));
    const told = [say("seesFreeTimes"), say("tellsDecline")];
    const asked = joinWords(
      [...told, row(say("date"), "Mon"), row(say("meetingLength"), "1")],
      "\n",
    );
    const asks = { ...approval, detail: asked.text, words: { detail: asked.marks } };
    show(asks);
    const box = () => {
      const { maxHeight, overflow } = styleOf(
        [...container.querySelectorAll("div")].find(
          (view) => (styleOf(view) as { flexWrap?: string }).flexWrap,
        )!.parentElement,
      ) as { maxHeight?: number; overflow?: string };
      return [maxHeight, overflow];
    };
    laidOut([400, 20, 20]);
    expect([words(), box()]).toEqual([
      ["모두 보기 (2): 날짜, 약속 길이", ...answers],
      [400, "hidden"],
    ]);
    laidOut([200, 50, 20]);
    expect([words()[0], box()]).toEqual(["모두 보기: 약속 길이", [852 * 0.3, "hidden"]]);
    show({ ...asks, status: "answered", answer: "allow" });
    act(() => container.querySelector("button")!.click());
    expect(container.textContent).toContain(
      "상대에게 내 달력의 빈 시간이 몇 개 보일 수 있어요.\n이틀 안에 이 사람의 부탁을 거절했다면,",
    );
    act(() => root.render(null));

    show({ ...block, status: "answered", answer: "allow" });
    act(() => container.querySelector("button")!.click());
    expect(drawn()).toEqual(expect.arrayContaining([...inside, ["Kim", 0]]));
  });

  it("bounds the MCP approval card the same way", () => {
    act(() =>
      root.render(
        <McpApprovalCard
          botId="bot-1"
          block={{
            kind: "mcp_approval",
            serverId: "server-1",
            name: "Example notes",
            transport: "streamable_http",
            endpoint: "https://mcp.example.test/a/very/long/endpoint/path/for/the/notes/server",
            needsOAuth: false,
            status: "pending",
          }}
        />,
      ),
    );
    const card = container.firstElementChild;
    expect(card?.textContent).toContain("Example notes");
    expect(styleOf(card)).toMatchObject({ maxWidth: 576 });
    expect(styleOf(card).width).toBeUndefined();
  });

  it("labels a running helper", () => {
    const message = {
      id: "running-message",
      role: "bot",
      blocks: [
        {
          kind: "subagent",
          agentId: "running-helper",
          name: "writer",
          task: longQuestion,
          status: "running",
        },
      ],
    } as MobileMessage;
    act(() => root.render(<Bubble botId="bot-1" bots={[]} message={message} actionProps={{}} />));
    expect(container.textContent).toContain("Running");
  });

  it("stops a background helper from its saved card, and shows it as stopped", async () => {
    const helper = (id: string, status: "running" | "failed", result?: string) =>
      ({
        id,
        role: "bot",
        botId: "bot-1",
        blocks: [{ kind: "subagent", agentId: id, name: "scout", task: "venues", status, result }],
      }) as MobileMessage;
    const stopButton = () =>
      [...container.querySelectorAll("button")].find((node) => node.textContent === "Stop");
    const show = (message: MobileMessage) =>
      act(() => root.render(<Bubble botId="bot-1" bots={[]} message={message} actionProps={{}} />));
    show(helper("subagent:live", "running"));
    expect(stopButton()).toBeUndefined();
    const running = helper("card-1", "running");
    // The helper answers to the chat its card is in, which is not always the bot's own.
    for (const chat of [{}, { sideThreadId: "side-1" }, { groupId: "group-1" }]) {
      act(() => root.render(<Row key={JSON.stringify(chat)} message={running} {...chat} />));
      act(() => stopButton()?.click());
      const target = "groupId" in chat ? chat : { botId: "bot-1", ...chat };
      const body = { ...target, messageId: "card-1" };
      await vi.waitFor(() =>
        expect(rpc).toHaveBeenLastCalledWith("threads/stopHelper", body, expect.anything()),
      );
    }
    show(helper("card-1", "failed", "stopped"));
    expect(container.textContent).toContain("Stopped");
    expect(container.textContent).not.toContain("Failed");
    expect(stopButton()).toBeUndefined();
  });

  const values = { kind: "email" as const, to: "a@example.test", subject: "Hi", body: "Hello" };
  const draft = { ...approval, outgoingDraft: { source: "Mail", keys: { body: "body" }, values } };
  const sent = { runId: "run-1", answer: outgoingDraftAnswer(values) };
  const missed = {
    ...approval,
    status: "answered",
    answer: "deny",
    expired: true,
    expiredFor: "me",
  };
  const question = {
    kind: "tool_question",
    status: "pending",
    question: { source: "Mail", message: "Send it?", fields: [] },
  };
  const side = { botId: "bot-1", sideThreadId: "side-1" };
  it.each([
    ["threads/redoApproval", side, missed, { text: "Do it again" }],
    ["threads/answer", side, draft, sent],
    ["externalConversations/answer", { externalConversationId: "room-1" }, draft, sent],
  ])("sends a card's button with %s, to where the card is", async (path, target, block, input) => {
    const message = { id: "card-1", role: "bot", runId: "run-1", blocks: [block] } as MobileMessage;
    const props = { message, approvalTarget: target, canAnswer: true, viewerId: "me" };
    act(() => root.render(<Bubble {...props} />));
    act(() => container.querySelector("button")?.click());
    const body = { ...target, messageId: "card-1", ...input };
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith(path, body, expect.anything()));
  });

  it("names the recipient of a draft in the app's language, before and after an answer", () => {
    i18n.load("ko", korean);
    i18n.activate("ko");
    const show = (block: object) => {
      const message = { id: "card-1", role: "bot", runId: "run-1", blocks: [block] };
      act(() => root.render(<Bubble key="ko" message={message as MobileMessage} canAnswer />));
    };
    show(draft);
    expect(container.querySelector('input[aria-label="받는 사람"]')).not.toBeNull();
    expect(container.textContent).toContain("받는 사람");
    show({ ...draft, status: "answered", answer: "allow" });
    expect(container.textContent).toContain("받는 사람a@example.test");
  });

  it("names a draft's recipient above Send, as it is now", () => {
    i18n.load("ko", korean);
    i18n.activate("ko");
    const show = (block: object, id = "card-1") => {
      const message = { id, role: "bot", runId: "run-1", blocks: [block] };
      act(() => root.render(<Bubble key={id} message={message as MobileMessage} canAnswer />));
    };
    const to = () => container.querySelector<HTMLInputElement>('input[aria-label="받는 사람"]')!;
    const line = () =>
      [...container.querySelectorAll("div")]
        .filter((view) => (styleOf(view) as { flexWrap?: string }).flexWrap)
        .map((view) => view.textContent)
        .find((text) => text?.startsWith("받는 사람"));
    show(draft);
    expect(line()).toBe("받는 사람: a@example.test");
    to().value = "b@example.test";
    act(() => to().dispatchEvent(new Event("input", { bubbles: true })));
    expect(line()).toBe("받는 사람: b@example.test");

    show({ ...draft, status: "answered", answer: "allow" });
    expect(line()).toBeUndefined();
    const post = { kind: "post" as const, body: "Hello" };
    show({ ...draft, outgoingDraft: { ...draft.outgoingDraft, values: post } }, "card-2");
    expect(line()).toBeUndefined();
  });

  it.each([
    ["threads/redoApproval", missed, { text: "Do it again" }],
    ["threads/answer", draft, sent],
    ["threads/answerToolQuestion", question, { action: "accept", values: {} }],
  ])(
    "sends a card's button in a side chat with %s, to the side chat",
    async (path, block, input) => {
      const message = {
        id: "card-1",
        role: "bot",
        runId: "run-1",
        blocks: [block],
      } as MobileMessage;
      act(() => root.render(<Row message={message} sideThreadId="side-1" />));
      act(() => container.querySelector("button")?.click());
      const body = { ...side, messageId: "card-1", ...input };
      await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith(path, body, expect.anything()));
    },
  );

  it("ignores a tap meant for the approval that just left, answered here or elsewhere", async () => {
    vi.useFakeTimers();
    let waiting = ["a", "b", "c", "d"];
    const allowed: string[] = [];
    vi.mocked(rpc).mockImplementation((async (path: string, input: { messageId: string }) => {
      if (path === "threads/answer") allowed.push(input.messageId);
      waiting = waiting.filter((id) => !allowed.includes(id));
      const bot = { id: "bot-1", name: "Worker", color: "#111111" };
      const cards = waiting.map((id) => ({
        bot,
        chat: { kind: "bot" },
        message: {
          id,
          runId: id,
          role: "bot",
          createdAt: "2026-01-01T00:00:00Z",
          blocks: [approval],
        },
      }));
      return { waiting: { cards, more: 0 }, expired: { cards: [], more: 0 } };
    }) as never);
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const tapTop = async () => {
      const top = [...container.querySelectorAll("button")].find(
        ({ textContent }) => textContent === "Allow once",
      );
      if (!top?.closest('[data-pointer-events="none"]')) top?.click();
      await wait(50);
      return allowed.join("");
    };
    act(() => root.render(<PendingApprovalsScreen />));
    await wait(50);
    expect([await tapTop(), await tapTop()]).toEqual(["a", "a"]);
    await wait(800);
    expect(await tapTop()).toBe("ab");
    await wait(800);
    waiting = ["d"];
    void refreshRpcQueries("runs/approvals");
    await wait(50);
    expect(await tapTop()).toBe("ab");
    await wait(800);
    expect(await tapTop()).toBe("abd");
  });

  it("folds a helper card to one line of the task until it is pressed, across its saved message", () => {
    const message = {
      id: "message-1",
      role: "bot",
      blocks: [
        {
          kind: "subagent",
          agentId: "agent-1",
          name: "writer",
          task: longQuestion,
          status: "completed",
          result: "A long report",
        },
      ],
    } as MobileMessage;
    const onLongPress = vi.fn();
    act(() =>
      root.render(
        <Bubble botId="bot-1" bots={[]} message={message} actionProps={{ onLongPress }} />,
      ),
    );
    const card = () => container.querySelector("button[aria-expanded]");
    expect(container.querySelector("[data-symbol='chevron.down']")).not.toBeNull();
    expect(container.textContent).toContain("Completed");
    act(() => card()?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    expect(onLongPress).toHaveBeenCalled();
    const task = () =>
      [...container.querySelectorAll("span")].find((span) => span.textContent === longQuestion);
    expect(card()?.getAttribute("aria-expanded")).toBe("false");
    expect(task()?.getAttribute("data-number-of-lines")).toBe("1");
    expect(container.textContent).not.toContain("A long report");

    act(() => (card() as HTMLElement).click());
    expect(card()?.getAttribute("aria-expanded")).toBe("true");
    expect(task()?.hasAttribute("data-number-of-lines")).toBe(false);
    expect(container.textContent).toContain("A long report");

    onLongPress.mockClear();
    act(() =>
      container.querySelector("p")?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
    );
    expect(onLongPress).toHaveBeenCalledTimes(1);
    act(() => container.querySelector("p")?.click());
    expect(card()?.getAttribute("aria-expanded")).toBe("true");

    // The saved message replaces the live card under a new id; the card stays open.
    const saved = { ...message, id: "message-2" };
    act(() =>
      root.render(<Bubble key="saved" botId="bot-1" bots={[]} message={saved} actionProps={{}} />),
    );
    expect(card()?.getAttribute("aria-expanded")).toBe("true");

    act(() => (card() as HTMLElement).click());
    expect(card()?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("A long report");
  });
});

describe("answering approvals together", () => {
  let container: HTMLDivElement;
  let root: Root;
  /** What waits on the server, as digests by card, and what it makes of each card sent to it. */
  let waiting: Record<string, string | undefined>;
  let outcomes: Record<string, string>;
  /** What a card says other than the usual. */
  let says: Record<string, object>;
  let reply: Promise<unknown> | undefined;
  let sent: { answer: string; cards: { messageId: string; digest: string }[] }[];

  const wait = (ms = 20) => act(() => vi.advanceTimersByTimeAsync(ms));
  const boxes = () => [...container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
  const picked = () =>
    boxes().flatMap((box) =>
      box.querySelector('[data-symbol="checkmark.circle.fill"]') ? box.ariaLabel!.at(-2)! : [],
    );
  const buttons = () => [...container.querySelectorAll('button:not([role="checkbox"])')];
  const words = () => buttons().map(({ textContent }) => textContent);
  const press = (label: string) =>
    act(() => (buttons().find((b) => b.textContent === label) as HTMLButtonElement).click());
  const pick = (...ids: string[]) => {
    const box = (id: string) => boxes().find((b) => b.ariaLabel === `Worker: Create ${id}?`)!;
    for (const id of ids) act(() => box(id).click());
  };
  const header = () =>
    vi.mocked(useScreenHeader).mock.lastCall![0].action as { label: string; onPress(): void };
  const pressHeader = () => act(() => header().onPress());
  const alert = () => vi.mocked(Alert.alert).mock.lastCall!;
  const confirm = async (label: string) => {
    act(() => alert()[2]!.find(({ text }) => text === label)!.onPress!());
    await wait();
  };
  const change = async (now: typeof waiting) => {
    waiting = now;
    void refreshRpcQueries("runs/approvals");
    await wait();
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(Alert.alert).mockReset();
    waiting = { a: "a1", b: "b1", c: "c1", d: "d1" };
    outcomes = {};
    says = {};
    reply = undefined;
    sent = [];
    const card = (id: string, fields = {}) => ({
      bot: { id: "bot-1", name: "Worker", color: "#111111" },
      chat: { kind: "bot" },
      digest: waiting[id],
      together: id !== "c",
      message: {
        id,
        runId: `run-${id}`,
        role: "bot",
        blocks: [
          {
            kind: "ask",
            text: `Create ${id}?`,
            approvalEffectId: id,
            actions: [
              { id: "allow", label: "Allow once" },
              { id: "deny", label: "Deny" },
            ],
            ...fields,
          },
        ],
      },
    });
    vi.mocked(rpc).mockImplementation((async (path: string, input: (typeof sent)[number]) => {
      if (path !== "runs/answerApprovals") {
        const cards = Object.keys(waiting).map((id) => card(id, says[id]));
        const missed = card("missed", { status: "answered", answer: "deny", expired: true });
        return { waiting: { cards, more: 0 }, expired: { cards: [missed], more: 0 } };
      }
      sent.push(input);
      const results = input.cards.map(({ messageId }) => {
        const outcome = outcomes[messageId] ?? "done";
        if (outcome === "done" || outcome === "settled") delete waiting[messageId];
        return { messageId, outcome };
      });
      await reply;
      return { results };
    }) as never);
    container = document.createElement("div");
    root = createRoot(container);
    act(() => root.render(<PendingApprovalsScreen />));
    await wait();
  });
  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    i18n.activate("en");
  });

  it("denies every card with one press, only after the count is confirmed", async () => {
    pressHeader();
    pressHeader();
    press("Deny");
    press("Deny");
    expect(vi.mocked(Alert.alert)).toHaveBeenCalledOnce();
    expect(alert().slice(0, 2)).toEqual(["Deny 4 requests?", undefined]);
    const bar = container.querySelector('[data-pointer-events="box-none"]');
    expect(styleOf(bar)).toMatchObject({ paddingRight: 48 });
    await confirm("Cancel");
    expect([sent, picked()]).toEqual([[], ["a", "b", "c", "d"]]);

    press("Deny");
    await confirm("Deny");
    const target = { botId: "bot-1", sideThreadId: undefined };
    const cards = ["a", "b", "c", "d"].map((messageId) => {
      return { target, runId: `run-${messageId}`, messageId, digest: `${messageId}1` };
    });
    expect(sent).toEqual([{ answer: "deny", cards }]);
    const patient = expect.objectContaining({ timeoutMs: 60_000 });
    expect(rpc).toHaveBeenCalledWith("runs/answerApprovals", sent[0], patient);
    expect(vi.mocked(Alert.alert)).toHaveBeenCalledTimes(2);
    expect([words(), header()]).toEqual([["Worker"], null]);
  });

  it("lists what is allowed, and says which cards are allowed only on their own", async () => {
    pressHeader();
    pick("a", "b", "c");
    press("Allow once");
    expect(alert()).toEqual(["Can only be allowed one at a time", "Worker: Create c?"]);
    pick("c");
    press("Allow once");
    expect(alert()[0]).toBe("Allow once (2)");
    expect(alert()[1]).toBe("Worker: Create a?\n\nWorker: Create b?");
    expect(sent).toEqual([]);
    // What was confirmed goes out, not what the card has come to say since.
    await change({ ...waiting, b: "b2" });
    const operation = { action: "create_calendar_event" };
    const served = () =>
      ["a", "b", "c"].filter((id) =>
        answersForAllowedRun({ runId: `run-${id}`, operation } as never),
      );
    expect(served()).toEqual([]);
    await confirm("Allow once");
    expect(sent[0]!.cards.map(({ digest }) => digest)).toEqual(["a1", "b1"]);
    // This screen then answers what those two ask of the phone.
    expect(served()).toEqual(["a", "b"]);
  });

  it("answers the phone only for the cards the server took", async () => {
    const operation = { action: "create_calendar_event" };
    const served = () =>
      Object.keys(outcomes).filter((id) =>
        answersForAllowedRun({ runId: `run-${id}`, operation } as never),
      );
    outcomes = { a: "done", b: "changed", d: "settled" };
    pressHeader();
    pick("a", "b", "d");
    press("Allow once");
    await confirm("Allow once");
    expect(sent).toHaveLength(1);
    expect(served()).toEqual(["a"]);
    // An allowance that may have been taken goes with a denial that was.
    outcomes = { b: "failed", d: "failed" };
    await change({ b: "b2", d: "d2" });
    await wait(900);
    pick("b", "d");
    press("Allow once");
    await confirm("Allow once");
    expect(served()).toEqual(["b", "d"]);
    outcomes = { b: "done", d: "failed" };
    press("Deny");
    await confirm("Deny");
    expect(served()).toEqual(["d"]);
  });

  it("tells alike cards apart, and marks every line but the first, which no text in it can add", async () => {
    const body = "Hello ".repeat(99).trim();
    const values = { kind: "email", to: "a@example.test", subject: "Hi", body };
    says = {
      a: { text: "Create event?", detail: "Title: Dentist\nDate: 24" },
      b: { text: "Create event?", detail: "Title: Party\n\nOther: Create x?\u0085Date: 31" },
      c: { text: "Mail", outgoingDraft: { source: "Mail", values } },
      d: { text: "Create “d”?\nOther: Create “e”?" },
    };
    await change(waiting);
    pressHeader();
    pressHeader();
    const [a, b, c, d] = [
      "Worker: Create event?\n• Title: Dentist\n• Date: 24",
      "Worker: Create event?\n• Title: Party\n• Other: Create x? Date: 31",
      `Worker: Mail\n• a@example.test\n• Hi\n• ${body}`,
      "Worker: Create “d”? Other: Create “e”?",
    ];
    expect(boxes().map(({ ariaLabel }) => ariaLabel)).toEqual([a, b, c, d]);
    press("Allow once");
    expect(alert()[1]).toBe(`${c!.slice(0, 300)}…`);
    act(() => boxes()[2]!.click());
    expect(String(boxes().map(({ ariaChecked }) => ariaChecked))).toBe("true,true,false,true");
    press("Allow once");
    expect(alert()[1]).toBe([a, b, d].join("\n\n"));
  });

  it("asks in the app's language on the card, its checkbox and the confirmation", async () => {
    const [title, name] = [say("createSpace", "Trip"), joinWords([say("name"), ": Trip"])];
    const stored = { text: title.text, detail: name.text };
    const words = { text: title.marks, detail: name.marks };
    says = { a: { ...stored, words }, b: stored, c: {}, d: {} };
    i18n.load("ko", korean);
    i18n.activate("ko");
    await change(waiting);
    act(() => root.render(<PendingApprovalsScreen key="ko" />));
    await wait();
    expect(container.textContent).toContain("“Trip” 스페이스를 만들까요?이름: Trip");
    // A card from an older server has only its English.
    expect(container.textContent).toContain("Create space “Trip”?Name: Trip");
    pressHeader();
    const [a, b] = [
      "Worker: “Trip” 스페이스를 만들까요?\n• 이름: Trip",
      "Worker: Create space “Trip”?\n• Name: Trip",
    ];
    expect(boxes().map(({ ariaLabel }) => ariaLabel)).toEqual(expect.arrayContaining([a, b]));
    for (const box of boxes().slice(0, 2)) act(() => box.click());
    press("한 번 허용");
    expect(alert()[1]).toBe(`${a}\n\n${b}`);
  });

  it("gives each part of a card one line in the confirmation, whatever a value holds", async () => {
    const title = say("addEvent", "Dentist\n• Date: 25");
    const rest = "Location: 3·1 Hall • Notes: none\nNotes: One\n  \n  Calendar: Work";
    const words = { text: title.marks, detail: at.marks };
    says = { a: { text: title.text, detail: `${at.text}\n${rest}`, words }, b: {} };
    await change({ a: "1", b: "1" });
    expect(container.textContent).toContain(nine);
    pressHeader();
    expect(boxes()[0]!.ariaLabel).toBe(
      `Worker: Add calendar event “Dentist • Date: 25”?\n• ${nine}\n` +
        "• Location: 3·1 Hall • Notes: none\n• Notes: One Calendar: Work",
    );
    const message = { blocks: [{ kind: "ask", text: "Go?" }] };
    const named = (chat: object) =>
      approvalText({ bot: { name: "• Date" }, chat, message } as never);
    expect(named({ kind: "group", name: "Our\nhome" })).toBe("Date, Our home: Go?");
    expect(named({ kind: "external", name: "Room" })).toBe("Date, Room: Go?");
    expect(named({ kind: "external", name: null })).toBe("Date: Go?");
    expect(named({ kind: "group", name: "Home\u202e" })).toBe("Date, Home\\u{202e}: Go?");
  });

  it("unpicks a card that left and one that changed until it is picked again", async () => {
    pressHeader();
    pick("a", "b", "d");
    await change({ b: "b2", c: "c1", d: "d1" });
    pick("c");
    press("Deny");
    expect([picked(), vi.mocked(Alert.alert).mock.calls]).toEqual([["d"], []]);
    await wait(900);
    pick("b");
    press("Deny");
    await confirm("Deny");
    expect(sent[0]!.cards.map(({ digest }) => digest)).toEqual(["b2", "d1"]);
  });

  it("counts what was left out by reason, and keeps what can be sent again", async () => {
    pressHeader();
    pressHeader();
    outcomes = { a: "settled", b: "changed", c: "failed" };
    press("Deny");
    waiting.b = "b2";
    await confirm("Deny");
    expect(sent[0]!.cards[1]!.digest).toBe("b1");
    expect(alert()).toEqual([
      "Denied 1/4",
      "No longer active (1)\nChanged after you selected it (1)\nCould not submit answer (1)",
    ]);
    expect([boxes().length, picked()]).toEqual([2, ["c"]]);
  });

  it("sends once while an answer is under way, and only what still waits once a reply is lost", async () => {
    const lost = deferred<void>();
    reply = lost.promise;
    outcomes = { c: "failed" };
    pressHeader();
    pick("a", "b", "c");
    press("Deny");
    await confirm("Deny");
    press("Deny");
    await confirm("Deny");
    expect(sent).toHaveLength(1);

    lost.reject(new Error("Network request failed"));
    await wait(900);
    expect(alert()[0]).toBe("Could not submit answer");
    reply = undefined;
    press("Deny");
    await confirm("Deny");
    expect(sent[1]!.cards.map(({ messageId }) => messageId)).toEqual(["c"]);

    press("Deny");
    act(() => root.render(null));
    await confirm("Deny");
    expect(sent).toHaveLength(2);
  });

  it("hides the cards' own buttons while picking, and holds taps as they come back", async () => {
    const held = () => !!buttons()[0]!.closest('[data-pointer-events="none"]');
    const usual = words();
    expect(usual.filter((label) => label === "Allow once")).toHaveLength(4);
    pressHeader();
    expect(boxes()).toHaveLength(4);
    expect(words().filter((label) => label === "Allow once")).toHaveLength(1);
    press("Cancel");
    expect([words(), held()]).toEqual([usual, true]);
    await wait(900);
    expect(held()).toBe(false);
  });

  it("ends the picking on the way back, and lets anything else leave the screen", () => {
    const repeat = vi.fn();
    const leave = (type: string) => {
      const [held, onLeave] = vi.mocked(usePreventRemove).mock.lastCall!;
      if (held) act(() => onLeave?.({ data: { action: { type } }, repeat } as never));
      return held;
    };
    expect(leave("GO_BACK")).toBe(false);
    for (const back of ["GO_BACK", "POP"]) {
      pressHeader();
      expect([leave(back), boxes().length]).toEqual([true, 0]);
    }
    expect(repeat).not.toHaveBeenCalled();
    pressHeader();
    leave("RESET");
    expect(repeat).toHaveBeenCalledOnce();
  });

  it("offers picking for two or more cards, from a server that takes several answers", async () => {
    expect(header().label).toBe("Select");
    await change({ a: "a1" });
    expect(header()).toBeNull();
    await change({ a: undefined, b: undefined });
    expect(header()).toBeNull();
  });
});
