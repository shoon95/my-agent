// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Bot, ThreadMessage } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { Toaster, toast } from "@rakazo/ui-web";
import type { ComponentProps } from "react";
import { act, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import type { RpcClient } from "../../../lib/query/rpc";
import { selectSpace } from "../../../lib/query/rpc";
import { ChatColumn } from "../chat/chat-column";
import { MessageHoverActions } from "../chat/message-hover-actions";
import { ChatComposerArea } from "../composer/chat-composer-area";
import { useRightPanel } from "../use-right-panel";
import { useSideChats } from "./use-side-chats";

const LIMIT = "You can't open more temporary chats. Delete one that's open, then try again.";
const CLI =
  "Temporary chats cannot use a model that runs through a signed-in app. Choose another model.";
const UNTIL = "2026-12-25T01:00:00.000Z";
const failure = (code: string) => Object.assign(new Error(code), { code });

/** 말을 나눈 임시 대화를 `open`에 열어 둔 서버. 10개가 차면 더 열지 않는다. */
function createServer() {
  const server = {
    refusal: null as string | null,
    open: [] as Awaited<ReturnType<RpcClient["threads"]["temporaryChats"]>>,
  };
  type Options = { signal?: AbortSignal };
  const threads = {
    sideChats: vi.fn(async () => []),
    startSideChat: vi.fn(),
    temporaryChatSupport: vi.fn(async () => ({ refusal: server.refusal })),
    openTemporaryChat: vi.fn(async (_input: object, _options?: Options) => {
      if (server.refusal) throw failure(server.refusal);
      if (server.open.length >= 10) throw failure("TEMPORARY_CHAT_LIMIT");
      return { id: "new", temporaryUntil: UNTIL };
    }),
    // 목록을 기다리는 동안 사람이 본 대화의 입력칸을 누른다.
    temporaryChats: vi.fn(async (_input?: undefined, _options?: Options) => {
      field().focus();
      return server.open;
    }),
    closeTemporaryChat: vi.fn(async ({ sideThreadId }: { sideThreadId: string }) => {
      const left = server.open.filter(({ id }) => id !== sideThreadId);
      if (left.length === server.open.length) throw failure("NOT_FOUND");
      server.open = left;
      return { ok: true };
    }),
  };
  return Object.assign(server, { threads });
}
const fill = (botId: string | null, more?: object) => {
  server.open = Array.from({ length: 10 }, (_, n) => ({
    id: `chat-${n}`,
    botId,
    messageId: botId && "reply-1",
    botName: "Bea",
    temporaryUntil: `2026-12-25T01:${10 + n}:00.000Z`,
    ...more,
  }));
};

const bots = [
  { id: "bot-1", name: "Ada", color: "orange", threadId: "main-1" },
  { id: "bot-2", name: "Bea", color: "orange", threadId: "main-2" },
] as Bot[];
const messages = ["reply-1", "asked-1", "reply-2", "subagent:1"].map((id, seq) => {
  const role = id === "asked-1" ? "user" : "bot";
  const blocks = [{ kind: "text", text: "Hello." }];
  return { id, role, seq, createdAt: "2026-12-24T01:00:00.000Z", blocks };
}) as unknown as ThreadMessage[];

let server: ReturnType<typeof createServer>;
let root: ReturnType<typeof createQueryRoot>;
let container: HTMLDivElement;
let path: string;
let go: (path: string) => void;
/** 옮겨 간 본 대화를 아직 읽지 못했다. */
let loading: boolean;
/** 옆 판이 보이는 곁가지. */
let beside: ReturnType<ReturnType<typeof useSideChats>["panel"]>;

function Chat() {
  [path, go] = useState("/app/bot-1");
  const id = path.split("/").at(-1)!;
  const active = bots.find((bot) => bot.id === id);
  const panel = useRightPanel({ searchParams: new URLSearchParams(), setSearchParams: vi.fn() });
  const shown = active ? { botId: id, threadId: active.threadId } : { groupId: id, threadId: id };
  const activeSnapshot = loading ? null : shown;
  const view = { activeSnapshot, transcript: { messages } };
  const args = [server, "user-1", view, panel, bots, "space-1", go];
  const chats = useSideChats(...(args as unknown as Parameters<typeof useSideChats>));
  beside = panel.panel === "side-chat" ? chats.panel({} as never) : undefined;
  const none = async () => {};
  const draft = { activePendingAttachments: [], replyQuotes: [], clearImageConfirmation: none };
  const composer = {
    composer: { ...draft, fileInputRef: { current: null } },
    inGroup: !active,
    active,
    activeGroup: active ? undefined : { id, name: "Group", members: [] },
    activeSnapshot,
    artifactTarget: {},
    startSideChat: chats.start,
  } as unknown as ComponentProps<typeof ChatComposerArea>;
  return (
    <>
      <ChatColumn
        {...({} as ComponentProps<typeof ChatColumn>)}
        temporaryChat={chats.temporaryChat}
        composer={<ChatComposerArea {...composer} />}
      >
        {messages.map((message) => (
          <div key={message.id} data-message={message.id}>
            <MessageHoverActions message={message} side="end" onReply={none} onReact={none} />
          </div>
        ))}
      </ChatColumn>
      <Toaster />
    </>
  );
}

const frame = () => new Promise(requestAnimationFrame);
/** 창이 초점을 받고, 질의가 타이머로 답을 알린 뒤까지 기다린다. */
const settle = (run: () => unknown) =>
  act(async () => {
    run();
    for (const wait of [flush, frame, frame, flush]) await wait();
  });
const start = () => settle(() => root.render(<Chat />));
const field = () => container.querySelector("textarea")!;
const moreButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-message="${id}"] [aria-label="More"]`)!;
/** 메시지의 "더 보기"를 연다. */
const more = (id: string) => settle(() => moreButton(id).click());
/** 입력칸에 `/`를 써서 메뉴를 연다. */
const slash = () =>
  settle(() => {
    field().focus();
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setValue.call(field(), "/");
    field().setSelectionRange(1, 1);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
/** 열린 메뉴의 줄마다 화면 읽기가 읽는 글. */
const items = () => [
  ...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="option"]'),
];
const label = (element: Element) => element.getAttribute("aria-label") ?? element.textContent;
const choices = () => items().filter((item) => label(item)?.startsWith("Temporary chat"));
const offered = () => choices().map(label);
const pick = () => choices()[0]!.click();
/** 첫 답의 메뉴에서 연다. */
const open = async () => {
  await more("reply-1");
  await settle(pick);
};
/** 판이 나올 때까지 초점이 머무는 글. */
const waiting = () => container.querySelector('main > [role="status"]');
/** 셸은 여기서 친 글자를 본 대화의 입력칸으로 보낸다. */
const leaks = () =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "h", bubbles: true, cancelable: true }),
  );
const dialog = () => document.querySelector('[role="dialog"]');
const rows = () => [...dialog()!.querySelectorAll<HTMLElement>("li button")];
const asked = () => document.querySelector('[role="alertdialog"]');
const press = (name: string) =>
  settle(() =>
    [...asked()!.querySelectorAll("button")].find((item) => item.textContent === name)!.click(),
  );
const toasts = () =>
  [...document.querySelectorAll("[data-sonner-toast]")].map((item) => item.textContent).join();
const anchors = () => server.threads.openTemporaryChat.mock.calls.map(([input]) => input);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  window.matchMedia ??= () =>
    ({ matches: true, addEventListener() {}, removeEventListener() {} }) as never;
  container = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(container);
  server = createServer();
  loading = false;
});
afterEach(() => {
  act(() => {
    toast.dismiss();
    root.unmount();
  });
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("봇의 답에서는 그 답에, 입력칸의 메뉴에서는 마지막 말에 이어서 연다", async () => {
  await start();
  await open();
  expect(beside).toMatchObject({ sideThreadId: "new", temporaryUntil: UNTIL });
  expect(beside!.focusInput!.current).toMatchObject({ id: "new" });
  expect([document.activeElement, leaks()]).toEqual([waiting(), false]);
  await slash();
  await settle(pick);
  const both = ["reply-1", "reply-2"].map((messageId) => ({ botId: "bot-1", messageId }));
  expect(anchors()).toEqual(both);
  // 메뉴를 열려고 쓴 글자는 본 대화에 남지 않는다.
  expect(field().value).toBe("");
  expect(server.threads.startSideChat).not.toHaveBeenCalled();
});

it("사람의 말, 그룹, 이 요청을 모르는 서버에는 단추가 없다", async () => {
  await start();
  for (const id of ["asked-1", "subagent:1"]) {
    await more(id);
    expect(items().map(label)).toContain("Copy id");
    expect(offered()).toEqual([]);
  }
  await settle(() => go("/app/g/group-1"));
  await slash();
  expect(items().map(label)).toContain("Settings: General");
  expect(items().map(label)).not.toContain("Side chat");
  expect(offered()).toEqual([]);
  await more("reply-1");
  expect(offered()).toEqual([]);
  server.threads.temporaryChatSupport.mockRejectedValue(failure("NOT_FOUND"));
  await settle(() => go("/app/bot-2"));
  await more("reply-1");
  expect(items().map(label)).toContain("Copy");
  expect(offered()).toEqual([]);
});

it("답을 기다리는 동안 다시 눌러도 하나만 열고, 끝없이 기다리지 않는다", async () => {
  await start();
  const time = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(time.signal);
  server.threads.openTemporaryChat.mockImplementation(
    (_input, options) =>
      new Promise((_resolve, reject) =>
        options?.signal?.addEventListener("abort", () => reject(options.signal!.reason)),
      ),
  );
  await open();
  await open();
  await slash();
  await settle(pick);
  expect(anchors()).toHaveLength(1);
  expect([document.activeElement, leaks()]).toEqual([waiting(), false]);
  expect(waiting()!.textContent).toBe("Temporary chat");
  await settle(() => time.abort(new DOMException("timed out", "TimeoutError")));
  expect(dialog()!.textContent).toContain("Temporary chat");
  expect(beside).toBeUndefined();
});

it("모델 때문에 열 수 없으면 단추에서 까닭까지 읽고, 눌러도 까닭만 알린다", async () => {
  server.refusal = "TEMPORARY_CHAT_MODEL";
  await start();
  for (const show of [() => more("reply-1"), slash]) {
    await show();
    expect(offered()).toEqual([`Temporary chat. ${CLI}`]);
    // 보이는 글은 이름뿐이다.
    expect(items().map((item) => item.textContent)).toContain("Temporary chat");
    await settle(pick);
    expect(dialog()!.textContent).toContain(CLI);
    expect([rows(), beside]).toEqual([[], undefined]);
    await vi.waitFor(() => expect(dialog()!.contains(document.activeElement)).toBe(true));
    await settle(() => dialog()!.querySelector("button")!.click());
    expect(dialog()).toBeNull();
    // 누른 자리로 돌아간다.
    expect(document.activeElement).toBe(show === slash ? field() : moreButton("reply-1"));
  }
  expect(server.threads.startSideChat).not.toHaveBeenCalled();
  // 모델을 바꾸면 메뉴를 열 때 새로 읽는다.
  server.refusal = null;
  await slash();
  expect(offered()).toEqual(["Temporary chat"]);
  await settle(pick);
  expect(beside).toMatchObject({ sideThreadId: "new" });
});

it.each([
  ["그 답이 지워졌으면", failure("NOT_FOUND"), "Original message unavailable"],
  ["연결이 끊겼으면", new TypeError("Failed to fetch"), "Could not reach the server"],
  ["프록시의 로그인 화면이 200으로 오면", null, "Something went wrong. Try again."],
])("여는 사이 %s 까닭을 알린다", async (_name, error, text) => {
  server.threads.openTemporaryChat.mockImplementationOnce(async () => {
    if (error) throw error;
    return undefined as never;
  });
  await start();
  await open();
  expect(dialog()!.textContent).toContain(text);
  expect(beside).toBeUndefined();
  await settle(() => go("/app/bot-2"));
  expect(dialog()).toBeNull();
});

type Late = ReturnType<typeof deferred<{ id: string; temporaryUntil: string }>>;
/** 여는 사이 다른 봇으로 간다. 새 브라우저는 이때 처음으로 공간을 고른다. */
const leave = async () => {
  const answer: Late = deferred();
  server.threads.openTemporaryChat.mockReturnValueOnce(answer.promise);
  await start();
  await open();
  await settle(() => {
    selectSpace("space-1");
    go("/app/bot-2");
  });
  return answer;
};

it("여는 사이 다른 봇으로 갔으면 화면을 바꾸지 않고 알리며, 누르면 그 대화로 간다", async () => {
  const answer = await leave();
  // 떠나온 대화에서 여는 중이어도, 간 곳에서 친 글자는 그 입력칸으로 간다.
  for (const id of ["g/group-1", "bot-2"]) {
    await settle(() => go(`/app/${id}`));
    expect(leaks()).toBe(true);
  }
  await settle(() => answer.resolve({ id: "late", temporaryUntil: UNTIL }));
  expect([path, beside]).toEqual(["/app/bot-2", undefined]);
  await vi.waitFor(() => expect(toasts()).toMatch(/^Temporary chatAda, until Dec 25, .*Open$/));
  // 이제 여는 것을 기다리지 않는다.
  for (const id of ["bot-1", "bot-2"]) {
    await settle(() => go(`/app/${id}`));
    expect(leaks()).toBe(true);
  }
  const button = document.querySelector<HTMLElement>("[data-sonner-toast] button")!;
  await settle(() => {
    field().focus();
    button.focus();
    button.click();
  });
  await vi.waitFor(() => expect(toasts()).toBe(""));
  expect([document.activeElement, leaks()]).toEqual([waiting(), false]);
  expect([path, beside?.sideThreadId]).toEqual(["/app/bot-1", "late"]);
});

it.each([
  ["bot-2", "열었거나", (answer: Late) => answer.resolve({ id: "late", temporaryUntil: UNTIL })],
  ["bot-2", "못 열었어도", (answer: Late) => answer.reject(new TypeError("Failed to fetch"))],
  ["bot-1", "못 열었어도", (answer: Late) => answer.reject(new TypeError("Failed to fetch"))],
])("%s의 다른 요청이 %s, 알림에서 열러 간 대화는 계속 기다린다", async (bot, _name, end) => {
  const first = await leave();
  await settle(() => first.resolve({ id: "first", temporaryUntil: UNTIL }));
  await settle(() => go(`/app/${bot}`));
  const answer: Late = deferred();
  server.threads.openTemporaryChat.mockReturnValueOnce(answer.promise);
  await open();
  loading = true;
  await settle(() => document.querySelector<HTMLElement>("[data-sonner-toast] button")!.click());
  expect([path, document.activeElement, leaks()]).toEqual(["/app/bot-1", waiting(), false]);
  await settle(() => end(answer));
  expect(leaks()).toBe(false);
  loading = false;
  await start();
  expect(beside!.focusInput!.current).toMatchObject({ id: "first" });
});

it("여는 사이 다른 봇으로 갔는데 못 열었으면 알림으로 알리고, 거기서 누른 것을 연다", async () => {
  const answer = await leave();
  await open();
  expect(anchors()).toHaveLength(1);
  await settle(() => answer.reject(new TypeError("Failed to fetch")));
  expect(dialog()).toBeNull();
  await vi.waitFor(() => expect(toasts()).toBe("Temporary chatCould not reach the server"));
  expect(anchors()[1]).toEqual({ botId: "bot-2", messageId: "reply-1" });
  expect([path, beside?.sideThreadId]).toEqual(["/app/bot-2", "new"]);
});

it("상한이면 열어 둔 것을 모두 보이고, 고른 것을 그 봇의 본 대화 옆에 연다", async () => {
  fill("bot-2");
  Object.assign(server.open[0]!, { botId: "bot-1", botName: "Ada" });
  await start();
  await open();
  expect(dialog()!.textContent).toContain(LIMIT);
  expect(rows()).toHaveLength(10);
  expect(server.threads.temporaryChats.mock.calls[0]![1]!.signal).toBeInstanceOf(AbortSignal);
  expect(rows().slice(0, 2).map(label)).toEqual([
    expect.stringMatching(/^Ada, until Dec 25, .*:10/),
    expect.stringMatching(/^Bea, until Dec 25, .*:11/),
  ]);
  await settle(() => rows()[0]!.click());
  expect([path, beside?.sideThreadId, dialog()]).toEqual(["/app/bot-1", "chat-0", null]);
  expect(document.activeElement).toBe(waiting());
  await open();
  await settle(() => rows()[1]!.click());
  expect([path, beside?.sideThreadId]).toEqual(["/app/bot-2", "chat-1"]);
  expect(beside!.temporaryUntil).toBe("2026-12-25T01:11:00.000Z");
  // 말을 보지 않고 지우는 길은 없다.
  expect(asked()).toBeNull();
  expect(server.threads.closeTemporaryChat).not.toHaveBeenCalled();
});

it.each([
  ["볼 수 없는 봇", null, { botName: "" }, "A bot you can't access"],
  ["보관한 봇", "bot-9", { botArchived: true }, "Bea"],
])("%s의 대화는 확인을 받아 지우고, 이어서 열려던 대화를 연다", async (_name, id, more, title) => {
  fill(id, more);
  await start();
  await open();
  await settle(() => rows()[3]!.click());
  expect(asked()!.textContent).toMatch(new RegExp(`^${title}, until Dec 25, .*:13`));
  expect(asked()!.textContent).toContain("can't be undone");
  await press("Cancel");
  // 취소하면 다른 것을 고를 수 있다.
  expect([asked(), rows().length]).toEqual([null, 10]);
  await settle(() => rows()[3]!.click());
  await press("Delete");
  expect(server.threads.closeTemporaryChat.mock.calls[0]![0]).toEqual({ sideThreadId: "chat-3" });
  expect([asked(), dialog()]).toEqual([null, null]);
  expect(anchors()).toEqual(Array(2).fill({ botId: "bot-1", messageId: "reply-1" }));
  expect(document.activeElement).toBe(waiting());
  expect(beside).toMatchObject({ sideThreadId: "new" });
  // 다시 상한이면 지난번에 물은 것은 남아 있지 않다.
  fill(id, more);
  await open();
  expect([asked(), rows().length]).toEqual([null, 10]);
});

it("목록에서 지우지 못했으면 알리고 남겨 두며, 이미 지워진 대화였으면 이어서 연다", async () => {
  fill(null);
  await start();
  await open();
  await settle(() => rows()[0]!.click());
  // 서버는 지웠는데 답을 잃었다.
  server.threads.closeTemporaryChat.mockImplementationOnce(async () => {
    server.open = server.open.slice(1);
    throw new TypeError("Failed to fetch");
  });
  await press("Delete");
  await vi.waitFor(() => expect(toasts()).toBe("Could not removeCould not reach the server"));
  expect(asked()).not.toBeNull();
  expect(anchors()).toHaveLength(1);
  await press("Delete");
  expect(beside).toMatchObject({ sideThreadId: "new" });
});

it("목록을 읽는 사이 자리가 났으면 한 번만 더 열고, 읽지 못하면 글만 알린다", async () => {
  await start();
  fill("bot-2");
  server.threads.temporaryChats.mockImplementationOnce(async () => {
    server.open = server.open.slice(1);
    return server.open;
  });
  await open();
  expect(anchors()).toHaveLength(2);
  expect(beside).toMatchObject({ sideThreadId: "new" });
  fill("bot-2");
  server.threads.temporaryChats.mockResolvedValueOnce("<html></html>" as never);
  await open();
  expect(dialog()!.textContent).toContain(LIMIT);
  expect(rows()).toEqual([]);
});
