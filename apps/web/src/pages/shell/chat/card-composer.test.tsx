// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { ProductItem } from "@rakazo/contracts";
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
import { ProductMessage } from "./product-message";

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

const product = (name: string, item: ProductItem) => (target: ArtifactTarget) => {
  render(<ProductMessage messageId="message-1" items={[item]} offset={0} target={target} />);
  const button = [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === name,
  );
  act(() => button!.click());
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
  ["an app", app],
])("leaves what %s asks for in the composer of the chat its card is in", (_, press) => {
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
    press(target);
    expect(offered).toHaveBeenCalledExactlyOnceWith(key);
    act(() => root.render(null));
  }
});
