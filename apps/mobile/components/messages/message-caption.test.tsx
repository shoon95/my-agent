// @vitest-environment jsdom

import type { Me } from "@rakazo/contracts";
import { lightTokens } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { EnrichedMarkdownTextProps } from "react-native-enriched-markdown";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenPageContext, UserMentionsContext } from "../../lib/messages/message-mentions";
import { accountRpcQuery, queryClient } from "../../lib/query/query";
import { MessageCaption } from "./message-caption";

const linking = vi.hoisted(() => ({
  canOpenURL: vi.fn(async () => true),
  openURL: vi.fn(async () => undefined),
}));
const alert = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ OS: "ios" }));
const calendar = vi.hoisted(() => ({ createEventInCalendarAsync: vi.fn(async () => ({})) }));
const enriched = vi.hoisted(() => ({
  props: undefined as EnrichedMarkdownTextProps | undefined,
}));

vi.mock("../../lib/notifications/live-notifications", () => ({ resumeLiveNotifications: vi.fn() }));
vi.mock("../../lib/api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("expo-calendar/legacy", () => calendar);
vi.mock("react-native-enriched-markdown", () => ({
  EnrichedMarkdownText: (props: EnrichedMarkdownTextProps) => {
    enriched.props = props;
    return createElement("rn-enriched-markdown", null, props.markdown);
  },
}));

// Mock the avatar and icon rendering, but retain the icon's color at the native boundary.
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => null }));
vi.mock("../native/native-symbol", () => ({
  NativeSymbol: ({ ios, color }: { ios: string; color: string }) =>
    createElement("span", { "data-symbol": ios, "data-color": color }),
}));

vi.mock("react-native", () => {
  function View({ children }: { children?: ReactNode }) {
    return createElement("div", null, children);
  }
  function Text(props: {
    children?: ReactNode;
    style?: unknown;
    accessibilityRole?: string;
    onPress?: () => void;
  }) {
    const style = Array.isArray(props.style) ? Object.assign({}, ...props.style) : props.style;
    return createElement(
      "span",
      { style, role: props.accessibilityRole, onClick: props.onPress },
      props.children,
    );
  }
  return {
    View,
    Text,
    ScrollView: View,
    Pressable: View,
    TextInput: Text,
    Image: () => createElement("img"),
    Animated: { View, createAnimatedComponent: (component: unknown) => component },
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (styles: unknown) => (Array.isArray(styles) ? Object.assign({}, ...styles) : styles),
      hairlineWidth: 1,
    },
    Platform: Object.assign(platform, { select: (options: { ios?: unknown }) => options.ios }),
    Linking: linking,
    Alert: {
      alert: (
        title: string,
        message: string,
        buttons?: Array<{ text: string; onPress?: () => void }>,
      ) => {
        alert(title, message);
        buttons?.find((button) => button.text === "Open")?.onPress?.();
      },
    },
    I18nManager: { isRTL: false },
    useColorScheme: () => "light",
    useWindowDimensions: () => ({ fontScale: 1 }),
  };
});

describe("attachment captions", () => {
  let root: Root;
  let container: HTMLDivElement;
  const caption = "**important** https://example.test/docs";

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function render(role: "bot" | "user", streaming = false) {
    act(() => {
      root.render(
        <MessageCaption
          role={role}
          text={caption}
          tokens={lightTokens}
          colorScheme="light"
          streaming={streaming}
        />,
      );
    });
  }

  it("hands bot Markdown to the native Markdown view", () => {
    render("bot");

    expect(container.querySelector("rn-enriched-markdown")?.textContent).toBe(
      "**important** https://example.test/docs",
    );
  });

  it("keeps user Markdown literal through LinkifiedText and links explicit URLs", async () => {
    render("user");

    expect(container.textContent).toBe("**important** \u2060\u2068example.test/docs\u2069");
    expect(container.querySelector('[style*="font-weight: 600"]')).toBeNull();
    const link = container.querySelector<HTMLElement>('[role="link"]');
    expect(link?.textContent).toBe("\u2060\u2068example.test/docs\u2069");

    await act(async () => link?.click());

    expect(linking.openURL).toHaveBeenCalledWith("https://example.test/docs");
  });

  it("labels shared text and mentions no one in it", () => {
    const role = "user";
    const everyone = { kind: "everyone", id: "everyone", name: "everyone" } as const;
    const show = (text: string) =>
      act(() =>
        root.render(
          <UserMentionsContext.Provider value={{ targets: [everyone], onOpenBot: vi.fn() }}>
            <MessageCaption
              role={role}
              text={text}
              sharedText="An article for @everyone"
              tokens={lightTokens}
              colorScheme="light"
              streaming={false}
            />
          </UserMentionsContext.Provider>,
        ),
      );
    show("Hi @everyone");
    expect(container.textContent).toMatch(/^Hi .*Shared textAn article for @everyone$/);
    expect(container.querySelectorAll("[data-symbol]")).toHaveLength(1);
    show("");
    expect(container.textContent).toBe("Shared textAn article for @everyone");
  });

  it("uses the received caption foreground for the everyone icon", () => {
    const role = "user";
    act(() => {
      root.render(
        <UserMentionsContext.Provider
          value={{
            targets: [{ kind: "everyone", id: "everyone", name: "everyone" }],
            onOpenBot: vi.fn(),
          }}
        >
          <MessageCaption
            role={role}
            received
            text="@everyone Sample caption"
            tokens={lightTokens}
            colorScheme="light"
            streaming={false}
          />
        </UserMentionsContext.Provider>,
      );
    });

    const icon = container.querySelector('[data-symbol="person.3"]');
    expect(icon?.getAttribute("data-color")).toBe(lightTokens.foreground);
  });

  it("opens the page a sent page link names from the user's bubble", async () => {
    const openPage = vi.fn();
    const role = "user";
    act(() => {
      root.render(
        <OpenPageContext.Provider value={openPage}>
          <MessageCaption
            role={role}
            text={"[Plan](page:pg_1)\nnice"}
            tokens={lightTokens}
            colorScheme="light"
            streaming={false}
          />
        </OpenPageContext.Provider>,
      );
    });

    expect(container.textContent).not.toContain("page:pg_1");
    const chip = container.querySelector<HTMLElement>('[role="link"]');
    expect(chip?.textContent).toContain("Plan");

    await act(async () => chip?.click());

    expect(openPage).toHaveBeenCalledWith("pg_1");
  });
});

const GEO = `geo:0,0?q=${encodeURIComponent("서울 중구 세종대로 110")}`;
const WEB_MAP = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent("서울 중구 세종대로 110")}`;

describe("details in a bot's message", () => {
  const text =
    "치과는 12월 24일(목) 오후 3시, 02-2345-6789예요. 서울 중구 세종대로 110이고 CJ대한통운 송장 1234-5678-9012로 보냈어요.";
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    vi.useFakeTimers({ now: new Date("2026-12-22T05:01:00.000Z"), toFake: ["Date"] });
    vi.stubEnv("TZ", "Asia/Seoul");
    account("Asia/Seoul");
    root = createRoot(document.createElement("div"));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    platform.OS = "ios";
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function account(timezone: string | null) {
    queryClient.setQueryData(accountRpcQuery("me").queryKey, { timezone } as Me);
  }

  function tappable(role: "bot" | "user", streaming = false, message = text) {
    enriched.props = undefined;
    act(() => {
      root.render(
        <MessageCaption
          role={role}
          text={message}
          sentAt="2026-12-22T05:00:00.000Z"
          tokens={lightTokens}
          colorScheme="light"
          streaming={streaming}
        />,
      );
    });
    const pattern = (enriched.props as EnrichedMarkdownTextProps | undefined)?.linkRecognition
      ?.text;
    return pattern ? [...message.matchAll(new RegExp(pattern, "g"))].map(([match]) => match) : [];
  }

  async function press(url: string) {
    await act(async () => enriched.props?.onLinkPress?.({ url }));
  }

  it("opens the dialer, the calendar form, the map and the carrier with what was tapped", async () => {
    expect(tappable("bot")).toEqual([
      "12월 24일(목) 오후 3시",
      "02-2345-6789",
      "서울 중구 세종대로 110",
      "1234-5678-9012",
    ]);

    await press("02-2345-6789");
    expect(linking.openURL).toHaveBeenLastCalledWith("tel:0223456789");
    await press("서울 중구 세종대로 110");
    expect(linking.openURL).toHaveBeenLastCalledWith(WEB_MAP);
    await press("1234-5678-9012");
    expect(linking.openURL).toHaveBeenLastCalledWith(
      "https://trace.cjlogistics.com/next/tracking.html?wblNo=123456789012",
    );
    await press("12월 24일(목) 오후 3시");
    await vi.waitFor(() =>
      expect(calendar.createEventInCalendarAsync).toHaveBeenCalledWith({
        title: text,
        startDate: new Date("2026-12-24T06:00:00.000Z"),
        endDate: new Date("2026-12-24T07:00:00.000Z"),
      }),
    );
    expect(linking.openURL).toHaveBeenCalledTimes(3);
  });

  // The form shows a time in the phone's zone, so any other would not read as the message does.
  it("reads times only while the account and the phone share a zone", async () => {
    const time = "12월 24일(목) 오후 3시";
    queryClient.clear();
    expect(tappable("bot", false, time)).toEqual([]);
    for (const zone of ["Europe/Paris", null, "Mars/Base", "ROK"]) {
      account(zone);
      const same = zone === null || zone === "ROK";
      expect(tappable("bot", false, time)).toEqual(same ? [time] : []);
    }
    vi.stubEnv("TZ", "Europe/Paris");
    await press(time);
    expect(calendar.createEventInCalendarAsync).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith("New event", time);
    expect(tappable("bot", false, time)).toEqual([]);
  });

  it.each([
    ["ios", true, [WEB_MAP], 1],
    ["android", true, [GEO], 0],
    ["android", false, [GEO, WEB_MAP], 1],
  ])("on %s, with a map app: %s, opens an address in %j", async (os, hasMapApp, urls, prompts) => {
    platform.OS = os;
    if (!hasMapApp) linking.openURL.mockRejectedValueOnce(new Error("No Activity found"));
    tappable("bot");
    await press("서울 중구 세종대로 110");
    await vi.waitFor(() => expect(linking.openURL.mock.calls).toEqual(urls.map((url) => [url])));
    expect(alert).toHaveBeenCalledTimes(prompts);
  });

  it("leaves a message that is still arriving and one the user wrote as they are", () => {
    expect(tappable("bot", true)).toEqual([]);
    expect(tappable("user")).toEqual([]);
  });
});
