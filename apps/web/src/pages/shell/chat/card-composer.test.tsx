// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { ProductItem } from "@rakazo/contracts";
import { priceAlertText } from "@rakazo/i18n/product-buy";
import { toast } from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { McpAppCard } from "../../../components/messages/McpAppCard";
import {
  forwardComposerOffers,
  subscribeComposerOffer,
} from "../../../lib/composer/composer-draft";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import { spaceQueries } from "../../../lib/query/query";
import { ProductMessage } from "./product-message";

const rpc = vi.hoisted(() => ({ me: vi.fn() }));
vi.mock("../../../lib/query/rpc", () => ({
  rpc,
  createSpaceRpc: () => rpc,
  selectedSpaceId: () => null,
}));

const mug = { title: "Mug", href: "https://shop.example.test/mug", images: [] };
const queryClient = new QueryClient();
const stops: (() => void)[] = [];
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  queryClient.setQueryData(["mcp-app-html", "app-1"], "<p>Example app</p>");
  answerMe({ priceWatchEnabled: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

const render = (card: ReactNode) =>
  act(() => root.render(<QueryClientProvider client={queryClient}>{card}</QueryClientProvider>));

function answerMe(answer: object) {
  rpc.me.mockResolvedValue(answer);
  queryClient.setQueryData(spaceQueries(null, null).me.queryKey(), answer as never);
}
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(({ textContent }) => textContent === name);

const shown = (item: ProductItem, target: ArtifactTarget = { botId: "bot-1" }) =>
  render(<ProductMessage messageId="message-1" items={[item]} offset={0} target={target} />);

const product = (name: string, item: ProductItem) => async (target: ArtifactTarget) => {
  shown(item, target);
  await act(async () => button(name)!.click());
};

function app(target: ArtifactTarget) {
  const block = {
    kind: "app" as const,
    artifactId: "app-1",
    server: "Example app",
    tool: "search",
    toolArguments: {},
    toolResult: {},
  };
  render(<McpAppCard block={block} target={target} />);
  const frame = container.querySelector("iframe")!;
  frame.focus();
  const send = (message: object) =>
    act(() => {
      const data = { type: "rakazo-app:view", gesture: "tap", message };
      window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data }));
    });
  send({ jsonrpc: "2.0", id: 1, method: "ui/initialize" });
  const params = { role: "user", content: [{ type: "text", text: "Book a table" }] };
  send({ jsonrpc: "2.0", id: 2, method: "ui/message", params });
}

it.each([
  ["Buy", product("Buy", mug)],
  ["Book", product("Book", { ...mug, isHotel: true })],
  ["Notify me", product("Notify me", { ...mug, inStock: false })],
  ["Price alert", product("Price alert", mug)],
  ["an app", app],
])("leaves what %s asks for in the composer of the chat its card is in", async (_, press) => {
  const chats = {
    "bot:bot-1:own": { botId: "bot-1" },
    "bot:bot-1:side-1": { botId: "bot-1", sideThreadId: "side-1" },
    "group:group-1": { groupId: "group-1" },
  };
  const offered = vi.fn();
  for (const key of Object.keys(chats)) stops.push(subscribeComposerOffer(key, () => offered(key)));
  // Only the bot's own chat answers for the bot, whichever of its threads it shows.
  stops.push(forwardComposerOffers("bot:bot-1", "bot:bot-1:own"));
  for (const [key, target] of Object.entries(chats)) {
    offered.mockClear();
    await press(target);
    expect(offered).toHaveBeenCalledExactlyOnceWith(key);
    act(() => root.render(null));
  }
});

function offers() {
  const offered = vi.fn();
  stops.push(subscribeComposerOffer("bot:bot-1", offered));
  return offered;
}

it("ends a price alert request where the price goes, once for a double click", async () => {
  const offered = offers();
  shown(mug);
  await act(async () => {
    button("Price alert")!.click();
    button("Price alert")!.click();
  });
  expect(offered).toHaveBeenCalledExactlyOnceWith(priceAlertText(mug));
  expect(offered.mock.lastCall?.[0]).toMatch(/Target price: $/);
});

it.each([
  ["a sold-out item", { ...mug, inStock: false }],
  ["a hotel", { ...mug, isHotel: true }],
  ["an item without a link", { ...mug, href: undefined }],
])("offers no price alert for %s", (_, item) => {
  shown(item);
  expect(button("Price alert")).toBeUndefined();
});

it("offers no price alert unless the server says it can watch a price", async () => {
  answerMe({});
  shown(mug);
  expect(button("Buy")).toBeDefined();
  expect(button("Price alert")).toBeUndefined();
  expect(rpc.me).not.toHaveBeenCalled();

  // The server was put back to an older one after the chat had asked.
  answerMe({ priceWatchEnabled: true });
  await act(() => vi.waitFor(() => expect(button("Price alert")).toBeDefined()));
  const offered = offers();
  const failed = vi.spyOn(toast, "error");
  rpc.me.mockResolvedValue({});
  await act(async () => button("Price alert")!.click());
  expect(offered).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledExactlyOnceWith("This server can't watch prices yet.");
  await act(() => vi.waitFor(() => expect(button("Price alert")).toBeUndefined()));
});
