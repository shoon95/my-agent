// @vitest-environment jsdom

import { LinkFaviconsContext, RemoteImagesContext } from "@rakazo/chat-ui/web";
import type { Bot, ThreadSnapshot } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { toast } from "@rakazo/ui-web";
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
const onSaved = vi.fn();
const onClose = vi.fn();
const gone = Object.assign(new Error("Resource not found"), { code: "NOT_FOUND", status: 404 });
/** 서버가 지울 시각. 지난 시각이면 판이 곧바로 다시 확인하므로, 날짜를 박지 않고 하루 뒤로 둔다. */
const UNTIL = new Date(Date.now() + 86_400_000).toISOString();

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
  const closeTemporaryChat = vi.fn(
    ({ sideThreadId }: { sideThreadId: string }, _options?: { signal?: AbortSignal }) =>
      ask<{ ok: true }>(
        () => threads.closeTemporaryChat({ sideThreadId }),
        () => {
          if (!space.alive.delete(sideThreadId)) throw gone;
          return { ok: true };
        },
      ),
  );
  const get = async (target: { botId: string; sideThreadId: string }) => {
    await head(target);
    return space.snapshots.get(target.sideThreadId);
  };
  const subscribe = () => new Promise(() => {});
  return Object.assign(space, {
    temporaryChats,
    closeTemporaryChat,
    rpc: { threads: { get, head, subscribe, send, temporaryChats, closeTemporaryChat } },
  });
}
let home: ReturnType<typeof createSpace>;
const icons = { load: vi.fn(async () => ({ icon: null })) };

function open(sideThreadId: string, temporaryUntil: string | null, text = "Hello.", at = home) {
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
  return show(sideThreadId, undefined, at);
}

/** 판을 연다. `temporaryUntil`은 본 대화의 줄이 알려 준 것이다. */
function show(sideThreadId: string, temporaryUntil?: string, at = home, more?: object) {
  const { rpc } = at;
  const none = () => {};
  const props = {
    bot,
    sideThreadId,
    temporaryUntil,
    onSaved,
    onClose,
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
      memberName: none,
    },
    transcriptProps: { rpc, voiceReady: true, onSpeak: none, peerBot: () => undefined },
    ...more,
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

function type(text: string, into = field()) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(into, text);
    into.dispatchEvent(new Event("input", { bubbles: true }));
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
const temporary = (id: string, text?: string, at?: typeof home) => open(id, UNTIL, text, at);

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

/** 임시 대화를 열거나 지우거나 24시간이 지나면, 그리고 끊겼다 이어지면 서버가 보내는 소식. */
const changed = () =>
  act(async () => {
    await spaceChanged("sideChats");
    await flush();
  });
const page = (status: number, body: string) => () =>
  new Response(body, { status, headers: { "content-type": "text/html" } });

/** 기다릴 시간이 다 된 때를 시험이 정한다. */
function stopAnswers() {
  const stopped = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(stopped.signal);
  onTestFinished(() => timeout.mockRestore());
  return stopped;
}
const noAnswer = (options?: { signal?: AbortSignal }) =>
  new Promise<never>((_, reject) => {
    const signal = options?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

describe("끝난 임시 대화에 쓰다 만 글", () => {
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
    // 두 소식을 다 받고도 글은 돌려받을 수 있고, 자동 새로 고침도 이 글을 지우지 않는다.
    expect(container.textContent).toContain("Which doctor?");
    expect(composerBlocksRequiredReload()).toBe(true);
    await act(async () => {
      root.render(null);
      await flush();
    });
    expect(composerBlocksRequiredReload()).toBe(false);
  });

  it("묻는 사이 판을 다시 열면 그 글은 두고, 다시 닫을 때 치운다", async () => {
    home.temporaryChats.mockRejectedValueOnce(new Error("offline"));
    await leave("side-8");
    expect(await reopened("side-8")).toBe("Draft for side-8");
    home.alive.delete("side-8");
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
    const stopped = stopAnswers();
    home.temporaryChats.mockImplementationOnce((_input, options) => noAnswer(options));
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

const NO_FILES = "Files can't be added to a temporary chat.";

it("방금 연 대화는 입력칸에서 시작하고, 그 뒤로는 초점을 옮기지 않는다", async () => {
  const focusInput = { current: { id: "side-39" } };
  await temporary("side-40");
  await show("side-40", undefined, home, { focusInput });
  expect(document.activeElement).toBe(document.body);
  // 아직 빈 대화를 다시 열면 서버가 같은 것을 주므로, 판이 이미 보고 있을 수도 있다.
  focusInput.current = { id: "side-40" };
  await show("side-40", undefined, home, { focusInput });
  expect(document.activeElement).toBe(field());
  expect(focusInput.current).toBeNull();
  // 끝난 대화였으면 그 글에서 시작한다.
  const elsewhere = document.body.appendChild(document.createElement("button"));
  elsewhere.focus();
  focusInput.current = { id: "side-41" };
  await show("side-41", UNTIL, home, { focusInput });
  expect(document.activeElement!.textContent).toBe(GONE);
  elsewhere.remove();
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
    expect(container.textContent).not.toContain(NO_FILES);
    paste({ text: long });
    expect(container.textContent).toContain("Attach as file");
    close();
    await temporary("side-2");
    expect(button("Attach file")).toBeNull();
    paste({ files: [file] });
    expect(container.textContent).not.toContain("note.txt");
    // 말없이 무시하지 않고 까닭을 보인다. 이어서 글을 쓰면 사라진다.
    expect(container.textContent).toContain(NO_FILES);
    type("Which doctor?");
    expect(container.textContent).not.toContain(NO_FILES);
    type("");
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

const GONE = "This chat was deleted or is no longer available.";
const NOTICE = "This chat isn't added to memory. It is deleted 24 hours after it was opened.";
const named = (name: string) =>
  [...document.querySelectorAll("button")].filter((item) => item.textContent === name);
const dialog = () => document.querySelector('[role="alertdialog"]');
/** 머리글의 단추로 확인 창을 연다. */
const askToDelete = () => act(async () => named("Delete")[0]!.click());
/** 확인 창에서 지운다. 답이 오기 전에 두 번 누른다. */
const confirmDelete = () =>
  act(async () => {
    const confirm = [...dialog()!.querySelectorAll("button")].at(-1)!;
    expect(confirm.textContent).toBe("Delete");
    confirm.click();
    confirm.click();
    await flush();
  });

describe("임시 대화를 보고 지우기", () => {
  let failed: ReturnType<typeof vi.spyOn>;
  let done: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    failed = vi.spyOn(toast, "error").mockReturnValue(0);
    done = vi.spyOn(toast, "success").mockReturnValue(0);
  });
  afterEach(() => vi.restoreAllMocks());

  it("임시 대화의 판에만 이름, 삭제, 안내 한 줄이 있고, 안내를 눌러도 같은 창이 열린다", async () => {
    await ordinary("side-1");
    expect(container.textContent).toContain("Side chat");
    expect([...named("Delete"), ...named(NOTICE)]).toEqual([]);
    close();
    await temporary("side-20");
    expect(container.textContent).toContain("Temporary chat");
    expect(container.textContent).not.toContain("Side chat");
    await act(async () => named(NOTICE)[0]!.click());
    expect(dialog()!.textContent).toMatch(
      /^Temporary chatDeleting this chat can't be undone\. What was sent to .* without what was said\./,
    );
    await act(async () => named("Cancel")[0]!.click());
    expect(dialog()).toBeNull();
    expect(home.closeTemporaryChat).not.toHaveBeenCalled();
  });

  it("두 번 눌러도 한 번만 지우고, 쓰던 글이 없으면 알리고 판을 닫는다", async () => {
    await temporary("side-21");
    await askToDelete();
    await confirmDelete();
    expect(home.closeTemporaryChat).toHaveBeenCalledTimes(1);
    expect(home.closeTemporaryChat.mock.calls[0]![0]).toEqual({ sideThreadId: "side-21" });
    expect(done).toHaveBeenCalledWith("Deleted");
    // 본 대화의 줄도 소식을 기다리지 않고 다시 읽는다.
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("쓰던 글이 있으면 판을 닫지 않고 돌려주고, 나눈 말과 입력칸은 없앤다", async () => {
    await temporary("side-22");
    type("Which doctor?\nOr nurse?");
    await askToDelete();
    await confirmDelete();
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(field()).toBeNull();
    expect(container.textContent).not.toContain("Hello.");
    expect(container.textContent).toMatch(/Deleted.*Which doctor\?\nOr nurse\?/s);
    expect(named("Delete")).toEqual([]);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await act(async () => named("Copy")[0]!.click());
    expect(writeText).toHaveBeenCalledWith("Which doctor?\nOr nurse?");
    close();
    await vi.waitFor(() => expect(composerBlocksRequiredReload()).toBe(false));
  });

  it("지우는 동안 온 소식은 직접 지운 것을 다르게 말하지 않는다", async () => {
    await temporary("side-23");
    type("Which doctor?");
    const answer = deferred<{ ok: true }>();
    home.closeTemporaryChat.mockReturnValueOnce(answer.promise);
    await askToDelete();
    await confirmDelete();
    home.alive.delete("side-23");
    await changed();
    // 답을 기다리는 동안 창은 닫히지 않는다.
    expect(named("Cancel")[0]!.disabled).toBe(true);
    expect(document.body.textContent).not.toContain(GONE);
    await act(async () => {
      answer.resolve({ ok: true });
      await flush();
    });
    expect(container.textContent).toContain("Deleted");
    expect(container.textContent).not.toContain(GONE);
    expect(container.textContent).toContain("Which doctor?");
  });

  it.each([
    ["연결이 끊겼으면", new TypeError("Failed to fetch"), undefined, "Could not reach the server"],
    ["프록시가 404로 답하면", undefined, page(404, "<html></html>"), expect.any(String)],
    [
      "프록시의 로그인 화면이 200으로 오면",
      undefined,
      page(200, "<html></html>"),
      expect.any(String),
    ],
  ])(
    "%s 지우지 못했다고 알리고 대화와 글을 그대로 둔다",
    async (_name, trouble, proxy, description) => {
      await temporary("side-24");
      type("Which doctor?");
      await askToDelete();
      Object.assign(home, { trouble, proxy });
      await confirmDelete();
      await vi.waitFor(() =>
        expect(failed.mock.calls).toEqual([["Could not remove", { description }]]),
      );
      Object.assign(home, { trouble: undefined, proxy: undefined });
      expect(container.textContent).toContain("Hello.");
      expect(field().value).toBe("Which doctor?");
      // 창이 열려 있어 바로 다시 할 수 있다.
      await confirmDelete();
      expect(home.alive.has("side-24")).toBe(false);
      expect(container.textContent).toContain("Deleted");
    },
  );

  it("답이 끝내 오지 않으면 기다리기를 그만두고 알려, 창에 갇히지 않는다", async () => {
    await temporary("side-28");
    const waited = stopAnswers();
    await askToDelete();
    home.closeTemporaryChat.mockImplementationOnce((_input, options) => noAnswer(options));
    await confirmDelete();
    expect(named("Cancel")[0]!.disabled).toBe(true);
    await act(async () => {
      waited.abort(new DOMException("timed out", "TimeoutError"));
      await flush();
    });
    expect(failed).toHaveBeenCalledTimes(1);
    expect(named("Cancel")[0]!.disabled).toBe(false);
  });

  it("없는 대화라는 답 뒤에 확인하는 답이 오지 않아도 창에 갇히지 않는다", async () => {
    await temporary("side-29");
    stopAnswers();
    await askToDelete();
    home.alive.delete("side-29");
    const answer = deferred<void>();
    const list = home.temporaryChats.getMockImplementation()!;
    home.temporaryChats.mockImplementationOnce(() => answer.promise.then(() => list()));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pressed = confirmDelete();
      await vi.advanceTimersByTimeAsync(100);
      await pressed;
      expect(named("Cancel")[0]!.disabled).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
    } finally {
      vi.useRealTimers();
    }
    expect(failed).toHaveBeenCalledTimes(1);
    expect(named("Cancel")[0]!.disabled).toBe(false);
    // 늦게 온 답으로도 끝난 것을 안다.
    await act(async () => {
      answer.resolve();
      await flush();
    });
    expect(container.textContent).toContain(GONE);
  });

  it("답을 못 받았지만 지워졌으면, 다음 소식에 끝난 것을 안다", async () => {
    await temporary("side-25");
    await askToDelete();
    home.closeTemporaryChat.mockImplementationOnce(async () => {
      home.alive.delete("side-25");
      throw new TypeError("Failed to fetch");
    });
    await confirmDelete();
    expect(failed).toHaveBeenCalledTimes(1);
    await changed();
    expect(dialog()).toBeNull();
    expect(container.textContent).toContain(GONE);
  });

  it("다른 탭에서 먼저 지웠으면 실패로 말하지 않고 끝난 것을 보이며 글을 돌려준다", async () => {
    await temporary("side-26");
    type("Which doctor?");
    await askToDelete();
    home.alive.delete("side-26");
    await confirmDelete();
    expect(failed).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(container.textContent).toContain(GONE);
    expect(container.textContent).toContain("Which doctor?");
  });

  it("지우는 동안 판을 떠나도 실패는 알린다", async () => {
    await temporary("side-27");
    const answer = deferred<{ ok: true }>();
    home.closeTemporaryChat.mockReturnValueOnce(answer.promise);
    await askToDelete();
    await confirmDelete();
    close();
    await act(async () => {
      answer.reject(new TypeError("Failed to fetch"));
      await flush();
    });
    expect(failed).toHaveBeenCalledWith("Could not remove", {
      description: "Could not reach the server",
    });
  });
});

describe("열어 둔 임시 대화가 끝나면", () => {
  it("소식을 받고 끝난 것을 보인다. 아직 있거나 확인하지 못하면 그대로 둔다", async () => {
    await temporary("side-30");
    await changed();
    home.hidden.add("side-30");
    await changed();
    home.proxy = page(200, "<html></html>");
    await changed();
    home.proxy = undefined;
    expect(container.textContent).toContain("Hello.");
    home.alive.delete("side-30");
    const elsewhere = document.body.appendChild(document.createElement("input"));
    onTestFinished(() => elsewhere.remove());
    elsewhere.focus();
    await changed();
    // 다른 곳에 쓰던 사람의 초점은 옮기지 않는다.
    expect(document.activeElement).toBe(elsewhere);
    expect(container.textContent).toContain(GONE);
    expect(container.textContent).not.toContain("Hello.");
    // 돌려줄 글이 없으면 복사 단추도 없다. 판은 저절로 닫히지 않는다.
    expect(named("Copy")).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
    // 끝난 것을 안 대화는 더 묻지 않는다.
    home.temporaryChats.mockClear();
    await changed();
    expect(home.temporaryChats).not.toHaveBeenCalled();
  });

  it("이미 끝난 대화의 줄을 눌러 열면, 읽는 중으로 멈추지 않고 끝난 것을 보인다", async () => {
    await show("side-31", UNTIL);
    await vi.waitFor(() => expect(container.textContent).toContain(GONE));
    expect(container.textContent).toContain("Temporary chat");
    expect(named("Delete")).toEqual([]);
  });

  it("보내다 없는 대화라는 답을 받으면 끝난 것을 보이고 글을 돌려준다", async () => {
    await temporary("side-32");
    type("Which doctor?");
    home.alive.delete("side-32");
    send.mockRejectedValueOnce(gone);
    field().focus();
    await enter();
    // 입력칸이 없어져도 초점은 길을 잃지 않고, 화면 읽기가 끝난 것을 읽는다.
    expect(document.activeElement!.textContent).toBe(GONE);
    expect(container.textContent).toContain(GONE);
    expect(container.textContent).toContain("Which doctor?");
  });

  it("보내는 중에 다음 글을 쓰다 끝나면, 그사이 판을 다시 열었어도 늦게 돌아온 앞 글까지 돌려준다", async () => {
    const sent = deferred<object>();
    send.mockReturnValueOnce(sent.promise);
    await temporary("side-40");
    type("Which doctor?");
    await enter();
    type("Or nurse?");
    close();
    await temporary("side-40");
    home.alive.delete("side-40");
    await changed();
    expect(container.textContent).not.toContain("Which doctor?");
    await act(async () => {
      sent.reject(gone);
      await flush();
    });
    expect(container.textContent).toContain("Which doctor?\n\nOr nurse?");
  });

  it.each([
    ["받았다고 답하면 그 글을 내린다", true, false],
    ["받았다고 답하면, 그사이 판을 다시 열었어도 그 글을 내린다", true, true],
    ["거절하면 그 글을 그대로 돌려준다", false, false],
  ])("보내는 중에 끝나고 서버가 %s", async (_name, accepted, reopened) => {
    const sent = deferred<object>();
    send.mockReturnValueOnce(sent.promise);
    await temporary("side-34");
    type("Which doctor?");
    await enter();
    if (reopened) {
      close();
      await temporary("side-34");
    }
    home.alive.delete("side-34");
    await changed();
    expect(container.textContent).toContain("Which doctor?");
    await act(async () => {
      if (accepted) sent.resolve({ seq: 2 });
      else sent.reject(gone);
      await flush();
    });
    expect(container.textContent).toContain(GONE);
    expect(container.textContent!.includes("Which doctor?")).toBe(!accepted);
    expect(named("Copy")).toHaveLength(accepted ? 0 : 1);
  });

  it.each([
    ["다른 곳에서 끝나면", false],
    ["여기서 지우면", true],
  ])("%s 인용에 쓴 댓글도 돌려주고, 인용한 봇의 말은 돌려주지 않는다", async (_name, here) => {
    await temporary("side-35");
    Range.prototype.getBoundingClientRect ??= () => new DOMRect();
    const said = [...container.querySelectorAll("*")].findLast((at) => at.textContent === "Hello.");
    getSelection()!.selectAllChildren(said!);
    act(() => void document.dispatchEvent(new Event("selectionchange")));
    const cite = document.querySelector<HTMLButtonElement>('[data-testid="quote-selection"]')!;
    await act(async () => cite.click());
    type(
      "Is this right?",
      document.querySelector<HTMLTextAreaElement>("[data-testid=quote-comment]")!,
    );
    if (here) {
      await askToDelete();
      await confirmDelete();
    } else {
      home.alive.delete("side-35");
      await changed();
    }
    expect(container.textContent).toContain(here ? "Deleted" : GONE);
    expect(container.textContent).toContain("Is this right?");
    expect(container.textContent).not.toContain("Hello.");
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["임시 대화", UNTIL],
    ["보통 곁가지", null],
  ])(
    "%s를 처음 읽다 거절당했는데 끝난 것이 아니면, 알리고 다시 읽을 수 있다",
    async (_name, until) => {
      home.hidden.add("side-36");
      await open("side-36", until);
      close();
      home.temporaryChats.mockClear();
      await show("side-36", until ?? undefined);
      expect(container.textContent).toContain("Couldn’t load the side chat.");
      expect(container.textContent).not.toContain(GONE);
      // 본 대화의 줄이 임시 대화라고 알려 주므로, 끝난 것인지 묻고서 정한다.
      expect(home.temporaryChats).toHaveBeenCalledTimes(until ? 1 : 0);
      await act(async () => named("Retry")[0]!.click());
      expect(container.textContent).toContain("Couldn’t load the side chat.");
      home.hidden.delete("side-36");
      await act(async () => named("Retry")[0]!.click());
      expect(container.textContent).toContain("Hello.");
      expect(named("Retry")).toEqual([]);
    },
  );

  it.each([
    ["끝난 것을 보인다", true, GONE],
    ["아직 있다는 서버를 따른다. 이 컴퓨터의 시계가 빠른 것이다", false, "Hello."],
  ])("시간이 다 되면 소식을 기다리지 않고 확인해 %s", async (_name, over, shown) => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
      now: Date.parse(UNTIL) - 60_000,
    });
    try {
      await temporary("side-33");
      if (over) home.alive.delete("side-33");
      home.temporaryChats.mockClear();
      await act(() => vi.advanceTimersByTimeAsync(59_000));
      expect(home.temporaryChats).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(home.temporaryChats).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain(shown);
    } finally {
      vi.useRealTimers();
    }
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
