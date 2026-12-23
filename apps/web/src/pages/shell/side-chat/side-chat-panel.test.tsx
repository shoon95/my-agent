// @vitest-environment jsdom

import { LinkFaviconsContext, RemoteImagesContext } from "@rakazo/chat-ui/web";
import type { Bot, ThreadSnapshot } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import type { ComponentProps } from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  clearComposerDrafts,
  composerBlocksRequiredReload,
} from "../../../lib/composer/composer-draft";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { createSpaceRpc } from "../../../lib/query/rpc";
import { spaceChanged } from "../../../lib/query/space-changes";
import { LARGE_PASTE_THRESHOLD } from "../composer/composer";
import { SideChatPanel } from "./side-chat-panel";

vi.mock("../../../components/billing/SubscriptionGate", () => ({
  useBilling: () => ({ status: null, showPlans: () => {} }),
}));

const bot = { id: "bot-1", name: "Ada", color: "orange", threadId: "main" } as Bot;
const send = vi.fn();
const gone = Object.assign(new Error("Resource not found"), { code: "NOT_FOUND", status: 404 });

/** 공간 하나의 서버. */
function createSpace() {
  const space = {
    /** 열려 있는 임시 대화. */
    alive: new Set<string>(),
    /** 열려 있지만 지금은 볼 수 없는 대화. 서버는 끝난 대화처럼 없는 대화라고 답한다. */
    hidden: new Set<string>(),
    snapshots: new Map<string, ThreadSnapshot>(),
    /** 서버가 답하지 못하는 까닭. */
    trouble: undefined as Error | undefined,
    /** 서버 대신 프록시가 준 답. */
    proxy: undefined as (() => Response) | undefined,
  };
  const { threads } = createSpaceRpc("space-1");
  const ask = async <T,>(foreign: () => Promise<T>, own: () => T) => {
    if (space.trouble) throw space.trouble;
    if (!space.proxy) return own();
    vi.stubGlobal("fetch", async () => space.proxy!());
    return foreign();
  };
  const head = (target: { botId: string; sideThreadId: string }) =>
    ask(
      () => threads.head(target),
      () => {
        const { sideThreadId } = target;
        if (space.hidden.has(sideThreadId) || !space.alive.has(sideThreadId)) throw gone;
        return { threadId: sideThreadId, cursor: 1 };
      },
    );
  const temporaryChats = vi.fn((_input?: undefined, _options?: { signal?: AbortSignal }) =>
    ask<{ id: string }[]>(
      () => threads.temporaryChats(),
      () => [...space.alive].map((id) => ({ id })),
    ),
  );
  const get = async ({ sideThreadId }: { sideThreadId: string }) =>
    space.snapshots.get(sideThreadId);
  const subscribe = () => new Promise(() => {});
  return Object.assign(space, {
    temporaryChats,
    rpc: { threads: { get, head, subscribe, send, temporaryChats } },
  });
}
let home: ReturnType<typeof createSpace>;
const icons = { load: vi.fn(async () => ({ icon: null })) };

function open(sideThreadId: string, temporaryUntil: string | null, text = "Hello.", at = home) {
  const { rpc } = at;
  at.alive.add(sideThreadId);
  at.snapshots.set(sideThreadId, {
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
  } as unknown as ThreadSnapshot);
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

const enter = () =>
  act(async () => {
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
  });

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
  home = createSpace();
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
const temporary = (id: string, text?: string, at?: typeof home) =>
  open(id, "2026-12-25T01:00:00.000Z", text, at);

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

describe("끝난 임시 대화에 쓰다 만 글", () => {
  /** 임시 대화를 열거나 지우거나 24시간이 지나면, 그리고 끊겼다 이어지면 서버가 보내는 소식. */
  const changed = () =>
    act(async () => {
      await spaceChanged("sideChats");
      await flush();
    });
  /** 글을 쓰다 판을 닫는다. */
  const leave = async (id: string, at = home) => {
    await temporary(id, undefined, at);
    type(`Draft for ${id}`);
    await act(async () => {
      root.render(null);
      await flush();
    });
  };
  /** 판을 다시 열면 입력칸에 있는 글. */
  const reopened = async (id: string, at = home) => {
    await temporary(id, undefined, at);
    return field().value;
  };

  it("판을 닫아 둔 사이 끝나면 치워, 새로 고침을 더 미루지 않는다", async () => {
    await leave("side-4");
    await changed();
    // 아직 열려 있는 대화의 글은 남긴다.
    expect(composerBlocksRequiredReload()).toBe(true);
    home.alive.delete("side-4");
    home.trouble = new Error("offline");
    await changed();
    expect(composerBlocksRequiredReload()).toBe(true);
    home.trouble = undefined;
    // 연결이 잠깐 끊겼던 것이면 소식이 또 오지 않아도 다시 묻는다.
    await vi.waitFor(() => expect(composerBlocksRequiredReload()).toBe(false));
    home.temporaryChats.mockClear();
    await changed();
    // 치운 대화는 더 묻지 않는다.
    expect(home.temporaryChats).not.toHaveBeenCalled();
  });

  it("봇의 대화 방식이 바뀌거나 권한을 잃어 잠깐 볼 수 없는 동안에도 남긴다", async () => {
    await leave("side-5");
    home.hidden.add("side-5");
    await changed();
    home.hidden.clear();
    expect(await reopened("side-5")).toBe("Draft for side-5");
  });

  it.each([
    ["빈 404", 404, "", "text/plain"],
    ["HTML로 된 404", 404, "<html></html>", "text/html"],
    ["200으로 온 로그인 화면", 200, "<html></html>", "text/html"],
  ])("프록시가 서버 대신 답하면 남긴다: %s", async (_name, status, body, contentType) => {
    await leave("side-6");
    const headers = { "content-type": contentType };
    const proxy = vi.fn(() => new Response(body, { status, headers }));
    home.proxy = proxy;
    await changed();
    await vi.waitFor(() => expect(proxy).toHaveBeenCalled());
    await act(flush);
    home.proxy = undefined;
    expect(await reopened("side-6")).toBe("Draft for side-6");
  });

  it("열어 둔 판의 글은 사람이 보고 있으므로 두고, 판을 닫을 때 치운다", async () => {
    const otherTab = new BroadcastChannel("rakazo.deleted-chat");
    const heard = vi.fn();
    const listener = new BroadcastChannel("rakazo.deleted-chat");
    listener.onmessage = heard;
    await temporary("side-7");
    type("Which doctor?");
    home.alive.delete("side-7");
    await changed();
    expect(composerBlocksRequiredReload()).toBe(true);
    otherTab.postMessage(`bot:${bot.id}:side-7`);
    await vi.waitFor(() => expect(heard).toHaveBeenCalled());
    otherTab.close();
    listener.close();
    // 두 소식을 다 받고도 글은 그대로이고, 자동 새로 고침도 이 글을 지우지 않는다.
    expect(field().value).toBe("Which doctor?");
    expect(composerBlocksRequiredReload()).toBe(true);
    await act(async () => {
      root.render(null);
      await flush();
    });
    expect(composerBlocksRequiredReload()).toBe(false);
  });

  it("묻는 사이 판을 다시 열면 그 글은 두고, 다시 닫을 때 치운다", async () => {
    home.trouble = new Error("offline");
    await leave("side-8");
    expect(await reopened("side-8")).toBe("Draft for side-8");
    home.alive.delete("side-8");
    home.trouble = undefined;
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(composerBlocksRequiredReload()).toBe(true);
    close();
    await vi.waitFor(() => expect(composerBlocksRequiredReload()).toBe(false));
  });

  it("몰려온 소식은 한 번에 하나씩만 묻고, 묻는 사이 닫은 대화는 다음 답으로 정한다", async () => {
    await leave("side-9");
    await leave("side-10");
    const first = deferred<{ id: string }[]>();
    home.temporaryChats.mockClear();
    home.temporaryChats.mockReturnValueOnce(first.promise);
    await changed();
    // 이 대화는 앞의 물음보다 늦게 열려 그 답에 없다.
    await leave("side-11");
    await changed();
    await changed();
    expect(home.temporaryChats).toHaveBeenCalledTimes(1);
    home.alive.delete("side-9");
    await act(async () => {
      first.resolve([{ id: "side-10" }]);
      await flush();
    });
    expect(home.temporaryChats).toHaveBeenCalledTimes(2);
    expect(await reopened("side-9")).toBe("");
    close();
    expect(await reopened("side-10")).toBe("Draft for side-10");
    close();
    expect(await reopened("side-11")).toBe("Draft for side-11");
  });

  it("답이 끝내 오지 않으면 기다리기를 그만두고 다시 묻는다", async () => {
    await leave("side-12");
    home.alive.delete("side-12");
    const stopped = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(stopped.signal);
    onTestFinished(() => timeout.mockRestore());
    home.temporaryChats.mockImplementationOnce(
      (_input, options) =>
        new Promise((_, reject) => {
          const signal = options?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    await changed();
    expect(composerBlocksRequiredReload()).toBe(true);
    stopped.abort(new DOMException("timed out", "TimeoutError"));
    await vi.waitFor(() => expect(composerBlocksRequiredReload()).toBe(false));
  });

  it("공간이나 계정을 바꾼 뒤 늦게 온 답은 새로 연 곳의 글을 지우지 않는다", async () => {
    await leave("side-12");
    const late = deferred<{ id: string }[]>();
    home.temporaryChats.mockReturnValueOnce(late.promise);
    await changed();
    // 계정을 바꿀 때 하는 일.
    clearComposerDrafts();
    const next = createSpace();
    await leave("side-13", next);
    await act(async () => {
      late.resolve([]);
      await flush();
    });
    expect(await reopened("side-13", next)).toBe("Draft for side-13");
  });

  it("답이 없으면 소식 한 번에 다섯 번까지만 묻고, 다음 소식에 다시 묻는다", async () => {
    await leave("side-14");
    home.alive.delete("side-14");
    home.trouble = new Error("offline");
    home.temporaryChats.mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      void spaceChanged("sideChats");
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
    expect(home.temporaryChats).toHaveBeenCalledTimes(5);
    expect(composerBlocksRequiredReload()).toBe(true);
    home.trouble = undefined;
    await changed();
    expect(composerBlocksRequiredReload()).toBe(false);
  });

  it("보내는 중에 끝나면, 늦게 온 실패가 글을 되살리지 않는다", async () => {
    const sent = deferred<never>();
    send.mockReturnValueOnce(sent.promise);
    await temporary("side-15");
    type("Which doctor?");
    await enter();
    close();
    expect(composerBlocksRequiredReload()).toBe(true);
    home.alive.delete("side-15");
    await changed();
    await act(async () => {
      sent.reject(gone);
      await flush();
    });
    expect(composerBlocksRequiredReload()).toBe(false);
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
