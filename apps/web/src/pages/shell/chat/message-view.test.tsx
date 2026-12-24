// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { ThreadMessage } from "@rakazo/contracts";
import { webDirectionsUrl } from "@rakazo/core";
import { toast } from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "../../../lib/query/rpc";
import { PointPanelContext } from "../point-ask/point-panel-context";
import { pointPanelParts } from "../point-ask/point-panel-parts";
import { MessageView } from "./message-view";

const skills = vi.hoisted(() => ({
  updateDraft: vi.fn(async () => ({})),
  save: vi.fn(async () => ({})),
  testRun: vi.fn(async () => ({ runId: "run" })),
}));
const redoApproval = vi.hoisted(() => vi.fn(async () => ({ ok: true as const })));
vi.mock("../../../lib/query/rpc", () => ({
  rpc: { skills, artifacts: { get: vi.fn() } },
  createSpaceRpc: () => ({ threads: { redoApproval } }),
  selectedSpaceId: () => null,
}));

const queryClient = new QueryClient();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The product card row measures itself to place its arrows.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

type PeerBot = ComponentProps<typeof MessageView>["peerBot"];
const missingBot: PeerBot = () => undefined;
const existingBot: PeerBot = () => ({ color: "orange" });

const planner = (status: "created" | "archived" | "deleted" = "created") => ({
  kind: "child_bot" as const,
  botId: "child",
  name: "Planner",
  status,
});

function renderView(
  role: ThreadMessage["role"],
  blocks: ThreadMessage["blocks"],
  props: Partial<ComponentProps<typeof MessageView>> = {},
  panel = false,
) {
  const message: ThreadMessage = {
    id: "message",
    threadId: "thread",
    seq: 1,
    role,
    createdAt: new Date().toISOString(),
    blocks,
  };
  const view = (
    <MessageView
      rpc={rpc}
      artifactTarget={{ botId: "parent" }}
      canAnswer={false}
      canDismiss={false}
      message={message}
      onAnswer={vi.fn()}
      onOpenBot={vi.fn()}
      onOpenPeerMessages={vi.fn()}
      peerBot={existingBot}
      onRefresh={vi.fn()}
      onBotChanged={vi.fn()}
      onAddRoutine={vi.fn()}
      voiceReady={false}
      speaking={false}
      callHoldsSpeaker={false}
      onSpeak={vi.fn()}
      onOpenComputer={vi.fn()}
      onReleaseComputer={vi.fn()}
      showToolActivity={false}
      onReply={vi.fn()}
      onMarkUnread={vi.fn()}
      onReact={vi.fn()}
      {...props}
    />
  );
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        {panel ? (
          <PointPanelContext value={{ icons: new Map(), since: null, ...pointPanelParts }}>
            {view}
          </PointPanelContext>
        ) : (
          view
        )}
      </QueryClientProvider>,
    ),
  );
}

function renderMessage(
  blocks: ThreadMessage["blocks"],
  peerBot: PeerBot,
  mentions?: ReturnType<typeof planner>[],
) {
  const onOpenBot = vi.fn();
  renderView("bot", blocks, { mentions, onOpenBot, peerBot });
  const mention = container.querySelector<HTMLElement>('[data-testid="bot-mention"]')!;
  act(() => mention.click());
  return { mention, onOpenBot };
}

it("keeps a received peer marker off the user's side while user replies align to the end", () => {
  renderView("user", [
    { kind: "bot_message_received", fromBotId: "peer", fromBotName: "Atlas", text: "Done." },
  ]);
  const chip = container.querySelector('[data-testid="peer-receipt-chip"]');
  expect(chip?.textContent).toBe("Message from Atlas");
  expect(chip?.closest(".items-end")).toBeNull();

  renderView("user", [{ kind: "text", text: "Thanks." }]);
  expect(container.querySelector(".items-end")?.textContent).toContain("Thanks.");
});

it("names a new bot inline in the reply, in its color", () => {
  const { mention, onOpenBot } = renderMessage(
    [{ kind: "text", text: "Planner is ready." }],
    existingBot,
    [planner()],
  );
  const bubble = container.querySelector('[data-testid="message-bot-bubble"]');
  expect(bubble?.contains(mention)).toBe(true);
  expect(bubble?.textContent).toBe("Planner is ready.");
  expect(mention.tagName).toBe("BUTTON");
  expect(mention.querySelector("span[dir]")?.getAttribute("style")).toContain("color");
  expect(onOpenBot).toHaveBeenCalledWith("child");
});

it("puts the bot first when the reply does not name it", () => {
  renderMessage([{ kind: "text", text: "Ready when you are." }], existingBot, [planner()]);
  expect(container.querySelector('[data-testid="message-bot-bubble"]')?.textContent).toBe(
    "Planner Ready when you are.",
  );
});

it.each([
  ["no longer exists", "created", missingBot],
  ["was deleted", "deleted", existingBot],
] as const)("keeps the name without color or link when the bot %s", (_, status, peerBot) => {
  const { mention, onOpenBot } = renderMessage(
    [{ kind: "text", text: "Planner is gone." }],
    peerBot,
    [planner(status)],
  );
  expect(mention.textContent).toBe("Planner");
  expect(mention.tagName).toBe("SPAN");
  expect(mention.querySelector("span[dir]")?.getAttribute("style")).toBeNull();
  expect(onOpenBot).not.toHaveBeenCalled();
});

it("shows an announcement with no reply yet on its own", () => {
  const { mention, onOpenBot } = renderMessage([planner()], existingBot);
  expect(mention.textContent).toBe("Planner");
  expect(onOpenBot).toHaveBeenCalledWith("child");
});

it("names the bot once across a reply's text blocks", () => {
  renderMessage(
    [
      { kind: "text", text: "Setting up." },
      { kind: "text", text: "Planner is ready." },
    ],
    existingBot,
    [planner()],
  );
  expect(container.querySelectorAll('[data-testid="bot-mention"]')).toHaveLength(1);
  expect(container.textContent).toContain("Setting up.");
  expect(container.textContent).toContain("Planner is ready.");
});

it("keeps an edit made after a save when the saved status arrives late", async () => {
  const draft = {
    kind: "skill_draft" as const,
    skillId: "skill",
    name: "Weekly report",
    goal: "Send the weekly report",
    playbook: {
      whenToUse: "Fridays",
      inputs: [],
      steps: ["Collect"],
      howToCheck: "",
      whatToReturn: "",
      approvalBoundaries: "",
      failureHandling: "",
    },
    status: "draft" as const,
  };
  const render = (block: typeof draft | (Omit<typeof draft, "status"> & { status: "saved" })) =>
    root.render(
      <MessageView
        rpc={rpc}
        artifactTarget={{ botId: "parent" }}
        canAnswer={false}
        canDismiss={false}
        message={{
          id: "message",
          threadId: "thread",
          seq: 1,
          role: "bot",
          createdAt: new Date().toISOString(),
          blocks: [block],
        }}
        onAnswer={vi.fn()}
        onOpenBot={vi.fn()}
        onOpenPeerMessages={vi.fn()}
        peerBot={existingBot}
        onRefresh={() => Promise.reject(new Error("offline"))}
        onBotChanged={vi.fn()}
        onAddRoutine={vi.fn()}
        voiceReady={false}
        speaking={false}
        callHoldsSpeaker={false}
        onSpeak={vi.fn()}
        onOpenComputer={vi.fn()}
        onReleaseComputer={vi.fn()}
        showToolActivity={false}
        onReply={vi.fn()}
        onMarkUnread={vi.fn()}
        onReact={vi.fn()}
      />,
    );
  act(() => render(draft));
  await act(() => vi.dynamicImportSettled());
  const card = () => container.querySelector('[data-testid="skill-draft-card"]')!;
  const button = () =>
    [...card().querySelectorAll("button")].find((b) => /^Save/.test(b.textContent ?? ""))!;
  await act(async () => button().click());
  expect(button().textContent).toBe("Saved");

  const edit = () => [...card().querySelectorAll("button")].find((b) => b.textContent === "Edit")!;
  act(() => edit().click());
  let input = card().querySelector("input")!;
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  type("Edited");
  act(() => render({ ...draft, status: "saved" }));

  expect(input.value).toBe("Edited");
  expect(button().textContent).toBe("Save skill");

  // A different skill loads its own fields and opens as its summary, not in the editor.
  act(() => render({ ...draft, skillId: "other", name: "Other" }));
  expect(card().querySelector("input")).toBeNull();
  act(() => edit().click());
  input = card().querySelector("input")!;
  expect(input.value).toBe("Other");

  // A second save is not undone when the first save's status arrives after it.
  await act(async () => button().click());
  type("Newer");
  await act(async () => button().click());
  act(() => render({ ...draft, skillId: "other", name: "Other", status: "saved" }));
  expect(input.value).toBe("Newer");
  expect(button().textContent).toBe("Saved");
});

const ana = { id: "user-a", name: "Ana" };
const authored: ThreadMessage = {
  id: "message",
  threadId: "thread",
  seq: 1,
  role: "user",
  author: ana,
  blocks: [{ kind: "text", text: "Book the table" }],
  createdAt: new Date().toISOString(),
};

function renderAuthored(message: ThreadMessage, meId = "user-b") {
  renderView(message.role, message.blocks, { message, meId });
  const bubble = container.querySelector<HTMLElement>('[data-testid="message-user-bubble"]');
  if (!bubble?.parentElement) throw new Error("user bubble missing");
  return { bubble, row: bubble.parentElement };
}

it("names someone else's message", () => {
  renderAuthored(authored);

  expect(container.textContent).toBe("AnaBook the table");
});

function actionsLabel() {
  return container
    .querySelector('[role="group"][aria-label^="Message actions"]')
    ?.getAttribute("aria-label");
}

it("names the sender in another person's message actions", () => {
  renderAuthored(authored);

  expect(actionsLabel()).toContain("Ana");
});

it("leaves my own message actions without a sender name", () => {
  renderAuthored(authored, ana.id);

  expect(actionsLabel()).toMatch(/^Message actions, /);
  expect(actionsLabel()).not.toContain("Ana");
});

it("keeps my own message unnamed", () => {
  renderAuthored(authored, ana.id);

  expect(container.textContent).toBe("Book the table");
});

it("names the person a reply quotes instead of saying You", () => {
  renderAuthored({
    ...authored,
    author: undefined,
    replyToMessageId: "parent",
    replyPreview: { role: "user", author: ana, text: "Find us a restaurant" },
  });

  expect(container.querySelector('[data-testid="reply-parent-preview"]')?.textContent).toContain(
    "Ana: Find us a restaurant",
  );
});

function readAloudItem() {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (entry) => entry.textContent === "Read aloud",
  );
}

async function openMore() {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="More"]');
  await act(async () => trigger?.click());
}

it.each<ThreadMessage["blocks"]>([
  [{ kind: "text", text: "Hello" }],
  [
    {
      kind: "products",
      items: [{ title: "Kettle", price: "$32", images: ["https://images.example.test/photo.png"] }],
    },
  ],
])("reads the message aloud from its menu (%j)", async (...blocks) => {
  const onSpeak = vi.fn();
  renderView("bot", blocks, { onSpeak, voiceReady: true });
  await openMore();
  await act(async () => readAloudItem()?.click());
  expect(onSpeak).toHaveBeenCalledTimes(1);
  expect(onSpeak.mock.calls[0]?.[0]).toMatchObject({ id: "message" });
});

it("disables starting a read while a call holds the speaker, keeping stop available", async () => {
  renderView("bot", [{ kind: "text", text: "Hello" }], {
    voiceReady: true,
    callHoldsSpeaker: true,
  });
  await openMore();
  expect(readAloudItem()?.getAttribute("aria-disabled")).toBe("true");

  const onSpeak = vi.fn();
  renderView("bot", [{ kind: "text", text: "Hello" }], {
    voiceReady: true,
    callHoldsSpeaker: true,
    speaking: true,
    onSpeak,
  });
  const stop = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Stop reading aloud"]',
  );
  act(() => stop?.click());
  expect(onSpeak).toHaveBeenCalledTimes(1);
});

it("opens one counted peer line without an inline reply toggle", () => {
  const open = vi.fn();
  renderView(
    "bot",
    [{ kind: "bot_message_sent", toBotId: "peer", toBotName: "Researcher", text: "Request" }],
    {
      peerExchange: {
        peerBotId: "peer",
        peerBotName: "Researcher",
        count: 3,
        direction: "sent",
      },
      onOpenPeerMessages: open,
    },
  );
  const line = container.querySelector<HTMLButtonElement>('[data-testid="peer-receipt-chip"]');
  expect(line?.getAttribute("aria-label")).toBe("3 messages with Researcher");
  expect(container.querySelector('[data-testid="peer-replies-toggle"]')).toBeNull();
  act(() => line?.click());
  expect(open).toHaveBeenCalledWith({ peerBotId: "peer", peerBotName: "Researcher" });
});

it("sends a settings Undo through the chat's space client", async () => {
  const spaceRpc = { bots: { update: vi.fn(async () => ({})) } };
  renderView(
    "bot",
    [
      {
        kind: "ask",
        text: "Settings updated",
        status: "answered",
        settingsUpdate: {
          botId: "bot-1",
          before: { modelProvider: null, modelId: null, thinkingLevel: null },
          after: { modelProvider: "google", modelId: "gemini-3.8-flash", thinkingLevel: "high" },
        },
      },
    ],
    { rpc: spaceRpc as never },
  );
  const undo = [...container.querySelectorAll("button")].find((b) => b.textContent === "Undo");
  await act(async () => undo?.click());
  expect(spaceRpc.bots.update).toHaveBeenCalledTimes(1);
});

it.each([{ botId: "bot-1" }, { botId: "bot-1", sideThreadId: "side-1" }, { groupId: "group-1" }])(
  "stops a helper in the chat its saved card is in, never a turn's live one: %o",
  (artifactTarget) => {
    const spaceRpc = { threads: { stopHelper: vi.fn(async () => ({ ok: true })) } };
    const helper = (id: string): ThreadMessage => ({
      id,
      threadId: "thread",
      seq: 1,
      role: "bot",
      botId: "bot-1",
      createdAt: new Date().toISOString(),
      blocks: [{ kind: "subagent", agentId: id, name: "scout", task: "venues", status: "running" }],
    });
    const stopButton = () =>
      [...container.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-label") === "Stop",
      );
    renderView("bot", [], { message: helper("subagent:live"), rpc: spaceRpc as never });
    expect(stopButton()).toBeUndefined();
    renderView("bot", [], { message: helper("card-1"), rpc: spaceRpc as never, artifactTarget });
    act(() => stopButton()?.click());
    expect(spaceRpc.threads.stopHelper).toHaveBeenCalledExactlyOnceWith({
      ...artifactTarget,
      messageId: "card-1",
    });
  },
);

it("draws a reply's pictures in one row instead of one under another", async () => {
  vi.mocked(rpc.artifacts.get).mockResolvedValue({
    contentBase64: btoa("image"),
    mimeType: "image/png",
  } as never);
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:image",
    revokeObjectURL: () => undefined,
  });
  renderView("bot", [
    { kind: "image", artifactId: "a", mimeType: "image/png", name: "a.png" },
    { kind: "image", artifactId: "b", mimeType: "image/png", name: "b.png" },
    { kind: "image", artifactId: "c", mimeType: "image/png", name: "c.png" },
  ]);
  await act(async () => {});
  const tiles = [...container.querySelectorAll('[aria-label^="Show "]')];
  expect(tiles.map((tile) => tile.getAttribute("aria-label"))).toEqual([
    "Show a.png",
    "Show b.png",
    "Show c.png",
  ]);
  expect(new Set(tiles.map((tile) => tile.parentElement)).size).toBe(1);
});

it("shows a point capture only as the app icon in the point panel, without hover actions", () => {
  const blocks: ThreadMessage["blocks"] = [
    { kind: "point_source", app: "Files", role: "region", label: "Region", imageArtifactId: "cap" },
    { kind: "image", artifactId: "cap", mimeType: "image/png", name: "screen-region.png" },
    { kind: "image", artifactId: "own", mimeType: "image/png", name: "mine.png" },
    { kind: "text", text: "What is this?" },
  ];
  const actions = () => container.querySelector('[data-testid="message-hover-actions"]');
  renderView("user", blocks);
  expect(container.textContent).toContain("screen-region.png");
  expect(actions()).not.toBeNull();
  renderView("user", blocks, {}, true);
  expect(container.textContent).not.toContain("screen-region.png");
  expect(container.textContent).toContain("mine.png");
  expect(container.querySelector('[aria-label="Files"]')).not.toBeNull();
  expect(actions()).toBeNull();
});

const expiredCard: ThreadMessage["blocks"][number] = {
  kind: "ask",
  text: "Send the report?",
  approvalEffectId: "effect",
  status: "answered",
  answer: "deny",
  expired: true,
  expiredFor: "me",
  actions: [
    { id: "allow", label: "Allow once" },
    { id: "deny", label: "Deny" },
  ],
};
const redoButton = () =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === "Do it again");

it("길찾기 단추는 목적지와 방법을 보이고, 웹 지도를 새 창으로 연다", () => {
  const directions = { destination: "강남역", from: "서울역", by: "driving" as const };
  renderView("bot", [{ kind: "text", text: "[강남역](https://old.example.test)", directions }]);
  const [link, ...others] = container.querySelectorAll("a");
  expect(others).toEqual([]);
  expect(link!.textContent).toBe("강남역Start: 서울역Driving directions");
  expect(link!.getAttribute("href")).toBe(webDirectionsUrl(directions));
  expect(link!.target).toBe("_blank");
  expect(link!.rel).toBe("noopener noreferrer");
  expect(container.querySelector('[data-testid="message-hover-actions"]')).not.toBeNull();
});

it("asks for an approval nobody answered in time to be done again", async () => {
  renderView("bot", [expiredCard], { meId: "me" });
  expect(container.textContent).toContain("Expired");
  await act(async () => redoButton()!.click());
  expect(redoApproval).toHaveBeenCalledExactlyOnceWith({
    botId: "parent",
    messageId: "message",
    text: "Do it again",
  });
  // The card's own update can come late or never, while the server already started the run.
  expect(redoButton()).toBeUndefined();
  expect(container.textContent).toContain("Started again");
});

it("shows a card already done again, and offers it only to who could approve it", () => {
  renderView("bot", [{ ...expiredCard, redone: true }], { meId: "me" });
  expect(redoButton()).toBeUndefined();
  expect(container.textContent).toContain("Started again");
  renderView("bot", [expiredCard], { meId: "someone-else" });
  expect(redoButton()).toBeUndefined();
  // One from before the server kept who it waited for cannot be done again.
  for (const missing of [{ expired: undefined }, { expiredFor: undefined }]) {
    renderView("bot", [{ ...expiredCard, ...missing }], { meId: "me" });
    expect(redoButton()).toBeUndefined();
  }
});

it("says when doing an expired approval again failed, and lets it be pressed again", async () => {
  const toastError = vi.spyOn(toast, "error").mockReturnValue("");
  redoApproval.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  renderView("bot", [expiredCard], { meId: "me" });
  await act(async () => redoButton()!.click());
  expect(toastError).toHaveBeenCalledOnce();
  expect(redoButton()!.disabled).toBe(false);
});
