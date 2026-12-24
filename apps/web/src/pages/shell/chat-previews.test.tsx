// @vitest-environment jsdom

import type { Messages } from "@lingui/core";
import { i18n } from "@lingui/core";
import type { Bot, Group, SearchHit } from "@rakazo/contracts";
import { say } from "@rakazo/core";
import { messages as korean } from "@rakazo/i18n/locales/ko/messages.po";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyActivityFilters } from "../../lib/activity-list-filters";
import { QueryUserProvider } from "../../lib/query/query";
import { createQueryRoot } from "../../lib/query/query-root.test-support";

const client = vi.hoisted(() => ({ runs: { list: vi.fn(async () => ({ runs: [] })) } }));
vi.mock("../../lib/query/rpc", () => ({
  rpc: client,
  rpcForSpace: () => client,
  createSpaceRpc: () => client,
  selectedSpaceId: () => null,
}));

import { ActivityList } from "../space/ActivityList";
import { SpaceSearchResults } from "../space/SpaceSearch";
import { CommandPalette } from "./command-palette";
import { SidebarRoster } from "./sidebar/sidebar-roster";
import { sidebarGroupsForSpaces } from "./sidebar/space-sidebar";

const noop = () => {};
const { text, marks } = say("allow", "Send email → weekly\\_report");
const english = "Allow Send email → weekly_report?";
const words = "“Send email → weekly_report” 실행을 허용할까요?";
const chat = {
  ...{ spaceId: "space-1", description: "", status: "idle", color: "#111111", members: [] },
  ...{ pinned: false, sectionId: null, unread: true, updatedAt: new Date().toISOString() },
  preview: english,
};
const card = { previewCard: { text, words: marks } };
type Chats = { bots: Bot[]; groups: Group[] };
/** A bot and a group that both end in a card. */
const chats = (fields: object) =>
  ({
    bots: [{ ...chat, ...fields, id: "bot-1", name: "Worker" }],
    groups: [{ ...chat, ...fields, id: "group-1", name: "Team" }],
  }) as unknown as Chats;

const sidebar = ({ bots, groups }: Chats, query = "") =>
  sidebarGroupsForSpaces([{ id: "space-1", name: "Home", bots, groups, botSections: [] }], query);

const roster = (shown: Chats) => {
  const props = {
    inbox: { labels: new Map(), options: [] },
    sidebarGroups: sidebar(shown),
    collapsedSidebarSections: new Set(),
    dismissedRunErrorIds: new Set(),
    botsSidebarDensity: "comfortable",
    chatMenu: { menu: null, setMenu: noop, content: null, has: () => true },
    ...{ botSections: [], spaces: [], activeSnapshot: null, rosterDropAction: () => null },
  } as unknown as ComponentProps<typeof SidebarRoster>;
  return <SidebarRoster {...props} />;
};
const palette = ({ bots }: Chats) => (
  <CommandPalette open onOpenChange={noop} bots={bots} onSelectBot={noop} actions={[]} />
);
const activity = (shown: Chats) => (
  <ActivityList
    {...shown}
    toggledSections={new Set(["activity:unread"])}
    filters={emptyActivityFilters()}
    filtersExpanded={false}
    filtersId="filters"
    {...{ onToggleSection: noop, onOpenRun: noop, onOpenBot: noop }}
    {...{ onOpenGroup: noop, onFiltersChange: noop }}
  />
);

let root: ReturnType<typeof createQueryRoot>;
const show = (node: ReactNode) =>
  act(async () => root.render(<QueryUserProvider value="user-1">{node}</QueryUserProvider>));
const times = (line: string) => document.body.textContent!.split(line).length - 1;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    ...{ matches: false, addEventListener: noop, removeEventListener: noop },
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = noop;
      unobserve = noop;
      disconnect = noop;
    },
  );
  Element.prototype.scrollIntoView = noop;
  i18n.load({ en: {}, ko: korean as Messages });
  i18n.activate("ko");
  root = createQueryRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  i18n.activate("en");
  vi.unstubAllGlobals();
});

it.each([
  ["the sidebar", roster, 2],
  ["the command menu", palette, 1],
  ["unread activity", activity, 2],
] as const)("asks in the app's language in %s", async (_place, screen, rows) => {
  await show(screen(chats(card)));
  expect([times(words), times("Allow")]).toEqual([rows, 0]);
  // A server from before the words, and a chat that ends in anything else.
  await show(screen(chats({})));
  expect([times(words), times(english)]).toEqual([0, rows]);
});

it("finds a chat by the words of its card", async () => {
  const found = (query: string) => sidebar(chats(card), query).flatMap(({ bots }) => bots).length;
  expect([found("허용할까요"), found("다른 말")]).toEqual([2, 0]);
  await show(palette(chats(card)));
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const type = (query: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("다른 말");
  expect(times("Worker")).toBe(0);
  await type("허용할까요");
  expect(times("Worker")).toBe(1);
});

it("adds the chats whose card says what was typed to the sidebar's search results", async () => {
  // The server searches the card's stored English, so it finds nothing for the app's words.
  const results = (query: string, hits: SearchHit[] = [], shown = chats(card)) => (
    <SpaceSearchResults
      {...{ query, hits, ...shown, loading: false, error: null, onRetry: noop, onSelect: noop }}
    />
  );
  await show(results("허용할까요"));
  expect([times(words), times("Worker"), times("Team")]).toEqual([2, 2, 2]);
  await show(results("다른 말"));
  expect(times(words)).toBe(0);
  // A chat the server found is listed once. What it found in that chat opens something else.
  const hit = { botId: "bot-1", title: "Worker", snippet: english };
  for (const [kind, rows] of [
    ["conversation", 1],
    ["message", 2],
    ["file", 2],
    ["link", 2],
    ["routine", 2],
  ] as const) {
    await show(results("weekly_report", [{ ...hit, kind }]));
    expect([kind, times(words), times(english)]).toEqual([kind, rows, 1]);
  }
  // One that ends in anything else is left to the server.
  await show(results("weekly_report", [], chats({})));
  expect(times(english)).toBe(0);
});
