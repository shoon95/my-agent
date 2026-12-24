import type { Messages } from "@lingui/core";
import { i18n } from "@lingui/core";
import { say } from "@rakazo/core";
import { messages as korean } from "@rakazo/i18n/locales/ko/messages.po";
import type { ReactNode } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const presses = vi.hoisted(() => new Map<string, () => void>());
const previews = vi.hoisted(() => new Map<string, string>());
vi.mock("react-native", () => ({
  Pressable: ({
    children,
    accessibilityLabel,
  }: {
    children: ReactNode;
    accessibilityLabel: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../lib/native/native", () => ({ useThemedStyles: () => ({}) }));
vi.mock("../../lib/inbox/activity", () => ({ formatActivityRelativeTime: () => "" }));
vi.mock("./inbox-styles", () => ({ createInboxStyles: () => ({}) }));
vi.mock("../bots/bot-avatar", () => ({ BotAvatar: () => <i /> }));
vi.mock("../bots/group-avatar", () => ({ GroupAvatar: () => <i /> }));
vi.mock("./inbox-rows", () => ({
  FALLBACK_COLOR: "orange",
  SectionToggle: ({ title, collapsed }: { title: string; collapsed: boolean }) => (
    <button type="button" aria-label={`${collapsed ? "Expand" : "Collapse"} ${title}`} />
  ),
  ConversationRow: ({
    title,
    preview,
    unread,
    actions,
    accessibilityLabel,
    onPress,
  }: {
    title: string;
    preview: string;
    unread: boolean;
    actions?: string[];
    accessibilityLabel: string;
    onPress: () => void;
  }) => {
    presses.set(title, onPress);
    previews.set(title, preview);
    return (
      <button
        type="button"
        data-unread={unread || undefined}
        data-actions={actions?.join(" ")}
        aria-label={accessibilityLabel}
      >
        {title}
      </button>
    );
  },
  ChatSwipe: ({ rowKey, children }: { rowKey: string; children: ReactNode }) => (
    <section data-swipe={rowKey}>{children}</section>
  ),
}));

import { ActivitySection } from "./inbox-activity";

it("opens Needs attention and folds Working and Unread until the user opens them", () => {
  const markup = renderToStaticMarkup(
    createElement(ActivitySection, {
      activity: {
        active: [
          {
            runId: "ask",
            botId: "marketing",
            botName: "Marketing",
            status: "waiting_input",
            browserEgressRoute: "desktop",
          },
          { runId: "work", botId: "research", botName: "Research", status: "running" },
        ] as never,
        recent: [],
      },
      status: "loaded",
      bots: [
        { id: "marketing", name: "Marketing", status: "waiting_input" },
        { id: "research", name: "Research", status: "running" },
        { id: "writer", name: "Writer", status: "idle", unread: true },
      ] as never,
      groups: [{ id: "studio", name: "Studio", unread: true }] as never,
      toggledSections: new Set(["activity:unread"]),
      onToggleSection: () => undefined,
      openChat: () => undefined,
    }),
  );
  expect(markup).toContain('aria-label="Collapse Needs attention"');
  expect(markup).toContain('aria-label="Expand Working"');
  expect(markup).toContain('aria-label="Collapse Unread"');
  expect(markup).toContain('aria-label="Marketing, Needs input, Browsing through paired computer"');
  expect(markup).not.toContain("Research");
  expect(markup).toContain('data-unread="true" aria-label="Studio, unread"');
});

it("tracks the chat’s unread state as a bot moves to Recent and a group keeps working", () => {
  const render = (botUnread: boolean, groupUnread: boolean) =>
    renderToStaticMarkup(
      <ActivitySection
        activity={{
          active: [
            {
              runId: "work",
              botId: "writer",
              botName: "Writer",
              groupId: "team",
              groupName: "Team",
              status: "running",
            },
          ] as never,
          recent: [
            { runId: "done", botId: "writer", botName: "Writer", status: "completed" },
          ] as never,
        }}
        status="loaded"
        bots={[{ id: "writer", name: "Writer", unread: botUnread }] as never}
        groups={[{ id: "team", name: "Team", unread: groupUnread }] as never}
        toggledSections={new Set(["activity:unread", "activity:working"])}
        onToggleSection={() => undefined}
        openChat={() => undefined}
      />,
    );

  const direct = render(true, false);
  expect(direct).toContain('data-unread="true" aria-label="Writer, unread"');
  expect(direct.match(/data-unread/g)).toHaveLength(1);
  const group = render(false, true);
  expect(group).toContain('aria-label="Writer, Done"');
  expect(group).toContain('data-unread="true" aria-label="Writer, Team, unread,');
  expect(render(false, false)).not.toContain("unread");
});

it("asks in the app's language on an unread chat that ends in a card", () => {
  const { text, marks } = say("allow", "Send email → Kim");
  const chat = { unread: true, preview: text, previewCard: { text, words: marks } };
  i18n.load("ko", korean as Messages);
  i18n.activate("ko");
  try {
    renderToStaticMarkup(
      <ActivitySection
        activity={{ active: [], recent: [] }}
        status="loaded"
        bots={[{ ...chat, id: "writer", name: "Writer" }] as never}
        groups={[{ ...chat, id: "team", name: "Team" }] as never}
        toggledSections={new Set(["activity:unread"])}
        onToggleSection={() => undefined}
        openChat={() => undefined}
      />,
    );
  } finally {
    i18n.activate("en");
  }
  const words = "“Send email → Kim” 실행을 허용할까요?";
  expect([previews.get("Writer"), previews.get("Team")]).toEqual([words, words]);
});

it("offers the inbox swipe actions on activity rows and leaves out archived chats", () => {
  const markup = renderToStaticMarkup(
    createElement(ActivitySection, {
      activity: {
        active: [],
        recent: [
          { runId: "a", botId: "marketing", botName: "Marketing", status: "completed" },
          { runId: "b", botId: "archived", botName: "Archived", status: "completed" },
        ] as never,
      },
      status: "loaded",
      bots: [{ id: "marketing", name: "Marketing", status: "idle" }] as never,
      groups: [],
      toggledSections: new Set<string>(),
      onToggleSection: () => undefined,
      openChat: () => undefined,
      swipe: {
        botAction: () => undefined,
        groupAction: () => undefined,
        sections: [],
        onOrganize: () => undefined,
        onEditSection: () => undefined,
      },
    }),
  );
  expect(markup).toContain(
    '<section data-swipe="activity:bot:marketing"><button type="button" data-actions="unread archive pin" aria-label="Marketing, Done">Marketing</button></section>',
  );
  expect(markup).not.toContain("Archived");
});

it("opens the side chat a run is in, and otherwise the bot's own chat", () => {
  const openChat = vi.fn();
  renderToStaticMarkup(
    createElement(ActivitySection, {
      activity: {
        active: [
          {
            runId: "ask",
            botId: "marketing",
            botName: "Marketing",
            sideThreadId: "side",
            waitingMessageId: "card",
            status: "waiting_input",
          },
        ] as never,
        recent: [
          { runId: "done", botId: "writer", botName: "Writer", status: "completed" },
        ] as never,
      },
      status: "loaded",
      bots: [
        { id: "marketing", name: "Marketing" },
        { id: "writer", name: "Writer" },
      ] as never,
      groups: [],
      toggledSections: new Set<string>(),
      onToggleSection: () => undefined,
      openChat,
    }),
  );
  presses.get("Marketing")?.();
  presses.get("Writer")?.();
  expect(openChat.mock.calls).toEqual([
    [
      {
        pathname: "/thread",
        params: { messageId: "card", botId: "marketing", name: "Marketing", sideThreadId: "side" },
      },
    ],
    [{ pathname: "/thread", params: { botId: "writer", name: "Writer" } }],
  ]);
});

it.each([
  ["loading", ""],
  ["loaded", "No runs yet"],
  ["failed", "Could not load activity"],
] as const)("says why nothing is listed once the inbox is gone (%s)", (status, text) => {
  const markup = renderToStaticMarkup(
    createElement(ActivitySection, {
      activity: { active: [], recent: [] },
      status,
      bots: [],
      groups: [],
      toggledSections: new Set<string>(),
      onToggleSection: () => undefined,
      openChat: () => undefined,
    }),
  );
  expect(markup.replace(/<[^>]+>/g, "")).toBe(text);
});
