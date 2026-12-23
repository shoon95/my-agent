// @vitest-environment jsdom

import { LinkFaviconsContext, RemoteImagesContext } from "@rakazo/chat-ui/web";
import type { Bot, ThreadSnapshot } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import type { ComponentProps } from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearComposerDrafts,
  composerBlocksRequiredReload,
} from "../../../lib/composer/composer-draft";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { LARGE_PASTE_THRESHOLD } from "../composer/composer";
import { SideChatPanel } from "./side-chat-panel";

vi.mock("../../../components/billing/SubscriptionGate", () => ({
  useBilling: () => ({ status: null, showPlans: () => {} }),
}));

const bot = { id: "bot-1", name: "Ada", color: "orange", threadId: "main" } as Bot;
const send = vi.fn();
const icons = { load: vi.fn(async () => ({ icon: null })) };

function open(sideThreadId: string, temporaryUntil: string | null, text = "Hello.") {
  const snapshot = {
    threadId: sideThreadId,
    botId: bot.id,
    temporaryUntil,
    cursor: 1,
    olderCursor: null,
    run: null,
    messages: [
      {
        id: "message-1",
        threadId: sideThreadId,
        seq: 1,
        role: "bot",
        createdAt: "2026-12-24T01:00:00.000Z",
        blocks: [{ kind: "text", text }],
      },
    ],
  } as unknown as ThreadSnapshot;
  const waiting = () => new Promise(() => {});
  const rpc = {
    threads: { get: async () => snapshot, head: waiting, subscribe: waiting, send },
  };
  const none = () => {};
  const props = {
    bot,
    sideThreadId,
    onSaved: none,
    onClose: none,
    composerOptions: {
      rpc,
      activeId: bot.id,
      inGroup: false,
      activeBotId: { current: bot.id },
      activeGroupId: { current: undefined },
      botsRef: { current: [bot] },
      terminalRunReceipts: { current: new Set() },
      computerRef: { current: null },
      refreshBots: none,
      flushPendingBrowserNotifications: none,
      commitComputer: none,
    },
    // 본 대화에서 다 켜져 있어도 임시 대화의 곁가지에는 없어야 한다.
    composerProps: {
      inGroup: false,
      active: bot,
      enterToSend: true,
      phoneCallsEnabled: true,
      voiceCall: { open: none, ready: true, active: false },
      dictationTranscribe: true,
      artifactTarget: { botId: bot.id },
      mentionTargets: [],
      agentSkills: [],
    },
    transcriptProps: { rpc, voiceReady: true, onSpeak: none, peerBot: () => undefined },
  } as unknown as ComponentProps<typeof SideChatPanel>;
  return act(async () => {
    root.render(
      <RemoteImagesContext.Provider value={true}>
        <LinkFaviconsContext.Provider value={icons}>
          <SideChatPanel key={sideThreadId} {...props} />
        </LinkFaviconsContext.Provider>
      </RemoteImagesContext.Provider>,
    );
    await flush();
  });
}

let root: ReturnType<typeof createQueryRoot>;
let container: HTMLDivElement;
const field = () => container.querySelector("textarea")!;
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const close = () => act(() => root.render(null));

function type(text: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function paste(data: { text?: string; files?: File[] }) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const files = data.files ?? [];
  Object.assign(event, {
    clipboardData: {
      getData: () => data.text ?? "",
      files,
      types: files.length ? ["Files"] : ["text/plain"],
      items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
    },
  });
  act(() => void field().dispatchEvent(event));
}

/** 이 브라우저의 저장소에 적힌 모든 글. */
const stored = () => JSON.stringify({ ...localStorage, session: { ...sessionStorage } });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  window.matchMedia ??= () =>
    ({ matches: true, addEventListener() {}, removeEventListener() {} }) as never;
  HTMLElement.prototype.scrollTo = vi.fn();
  URL.createObjectURL ??= () => "blob:file";
  URL.revokeObjectURL ??= () => {};
  container = document.createElement("div");
  document.body.append(container);
  root = createQueryRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearComposerDrafts();
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const ordinary = (id: string, text?: string) => open(id, null, text);
const temporary = (id: string, text?: string) => open(id, "2026-12-25T01:00:00.000Z", text);

describe("쓰던 글", () => {
  it("보통 곁가지의 글은 브라우저에 적는다", async () => {
    await ordinary("side-1");
    type("Which hotel?");
    expect(stored()).toContain("Which hotel?");
  });

  it("임시 대화의 글은 이 탭의 메모리에만 두어, 닫았다 열어도 남고 브라우저에는 없다", async () => {
    await temporary("side-2");
    type("Which doctor?");
    expect(stored()).not.toContain("side-2");
    // 새로 고치면 사라지는 글이라, 앱이 스스로 새로 고치지 않는다.
    expect(composerBlocksRequiredReload()).toBe(true);
    close();
    await temporary("side-2");
    expect(field().value).toBe("Which doctor?");
    expect(stored()).not.toContain("Which doctor?");
  });

  it("임시 대화로 보낸 글과 다시 보낼 때 쓰는 번호도 브라우저에 남지 않는다", async () => {
    const enter = () =>
      act(async () => {
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await flush();
      });
    await temporary("side-3");
    send.mockRejectedValueOnce(new Error("offline"));
    type("Which doctor?");
    await enter();
    expect(field().value).toBe("Which doctor?");
    expect(stored()).not.toContain("side-3");
    send.mockResolvedValue({ seq: 2 });
    await enter();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0].clientNonce).toBe(send.mock.calls[0]![0].clientNonce);
    expect(field().value).toBe("");
    expect(composerBlocksRequiredReload()).toBe(false);
    expect(stored()).not.toContain("side-3");
  });
});

describe("말이 다른 곳으로 나가는 단추", () => {
  const menu = async () => {
    await act(async () => button("More")!.click());
    return [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
  };

  it("임시 대화의 답에는 읽어 주기와 페이지로 만들기가 없다", async () => {
    await ordinary("side-1");
    const items = await menu();
    expect(items).toEqual(expect.arrayContaining(["Share as page", "Read aloud"]));
    close();
    await temporary("side-2");
    expect(await menu()).toEqual(
      items.filter((item) => item !== "Share as page" && item !== "Read aloud"),
    );
  });

  it("임시 대화에는 파일을 붙이는 길이 없고, 긴 글은 글로만 들어간다", async () => {
    const long = "a".repeat(LARGE_PASTE_THRESHOLD + 1);
    const file = new File(["x"], "note.txt", { type: "text/plain" });
    await ordinary("side-1");
    expect(button("Attach file")).not.toBeNull();
    paste({ files: [file] });
    expect(container.textContent).toContain("note.txt");
    paste({ text: long });
    expect(container.textContent).toContain("Attach as file");
    close();
    await temporary("side-2");
    expect(button("Attach file")).toBeNull();
    paste({ files: [file] });
    expect(container.textContent).not.toContain("note.txt");
    paste({ text: long });
    expect(field().value).toBe(long);
    expect(container.textContent).not.toContain("Attach as file");
  });

  it("임시 대화에는 마이크와 통화가 없다", async () => {
    await temporary("side-2");
    expect(button("Hold to talk")).toBeNull();
    expect(container.querySelector('[data-testid="call-button"]')).toBeNull();
    expect(button("Send")).not.toBeNull();
  });
});

it("임시 대화의 답에 든 그림과 링크 아이콘은 누르기 전에 부르지 않는다", async () => {
  const photo = () => container.querySelector('img[src="https://example.org/photo.png"]');
  const text = "[Site](https://example.com) ![A photo](https://example.org/photo.png)";
  await temporary("side-2", text);
  expect(photo()).toBeNull();
  expect(icons.load).not.toHaveBeenCalled();
  close();
  await ordinary("side-1", text);
  expect(photo()).not.toBeNull();
  expect(icons.load).toHaveBeenCalledWith("https://example.com");
  close();
  await temporary("side-2", text);
  await act(async () => container.querySelector<HTMLElement>(".rk-chat-markdown-image")!.click());
  expect(photo()).not.toBeNull();
});
