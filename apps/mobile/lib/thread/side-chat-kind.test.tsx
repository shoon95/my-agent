// @vitest-environment jsdom

import { resolveComposerSendPlan } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { files } from "../composer/composer-disk.test-support";
import {
  composerDraftScope,
  readComposerDraft,
  writeComposerDraft,
} from "../composer/composer-draft";
import { dismissThreadNotifications } from "../notifications/live-notifications";
import { outboxDisk } from "./send/outbox-disk";
import { useKeptComments, useReturnedText } from "./send/returned-text";
import {
  clearUnsentSends,
  configureUnsentSends,
  hasUnsentSends,
  restoreUnsentSends,
  saveUnsentSends,
  useThreadFeedback,
} from "./send/thread-feedback";
import {
  closeSideChat,
  endedChatText,
  endSideChat,
  leavesEndedChat,
  useForgetSideChatEnd,
  useSideChatEnd,
} from "./side-chat-end";
import { noteSideChat, shownSideChatKind, sideChatKind } from "./side-chat-kind";

vi.mock("../api/api", () => ({ currentApiBase: () => "https://api.example.test" }));
vi.mock("../notifications/live-notifications", () => ({ dismissThreadNotifications: vi.fn() }));

const UNTIL = "2026-12-24T00:00:00.000Z";
const SESSION = {
  apiBase: "https://api.example.test",
  userId: "user-a",
  spaceId: "space-1",
  cacheSession: "session-1",
};
/** 이 글이 들어 있는 폰의 파일. */
const filesWith = (word: string) =>
  [...files.values()].filter((text) => text.includes(word)).length;
let chats = 0;
let id = "";
const scope = () => composerDraftScope("user-a", "bot-1", undefined, id, id)!;
beforeEach(() => {
  files.clear();
  id = `side-${++chats}`;
});

it("대화를 읽은 답으로 종류를 알고, 임시 대화로 알려진 것은 바뀌지 않는다", () => {
  expect(shownSideChatKind(id, null)).toBe("unknown");
  expect(shownSideChatKind(id, { threadId: "main", temporaryUntil: null })).toBe("unknown");
  expect(shownSideChatKind(id, { threadId: id, temporaryUntil: UNTIL })).toBe("temporary");
  expect(shownSideChatKind(id, { threadId: id })).toBe("temporary");
  // 옛 서버의 답에는 표시가 없다. 임시 대화도 없으므로 보통 곁가지다.
  expect(shownSideChatKind("old-server", { threadId: "old-server" })).toBe("ordinary");
});

describe("쓰다 만 글", () => {
  it("임시 대화의 글은 폰에 적지 않고, 화면을 나갔다 와도 남아 있다", () => {
    noteSideChat({ id, temporaryUntil: UNTIL });
    expect(writeComposerDraft(scope(), "말", [])).toBe(true);
    expect(filesWith("말")).toBe(0);
    expect(readComposerDraft(scope()).text).toBe("말");
    writeComposerDraft(scope(), "", []);
    expect(readComposerDraft(scope()).text).toBe("");
  });

  it("임시 대화의 번호를 본 대화로 잘못 열어도 쓰던 글을 보이거나 적지 않는다", () => {
    noteSideChat({ id, temporaryUntil: UNTIL });
    writeComposerDraft(scope(), "비밀 이야기", []);
    const main = composerDraftScope("user-a", "bot-1", undefined, id)!;
    expect(readComposerDraft(main).text).toBe("");
    expect(readComposerDraft(scope()).text).toBe("비밀 이야기");
  });

  it("종류를 모르는 동안 쓴 글은 화면을 나갔다 와도 남고, 보통 곁가지로 확인되면 적는다", () => {
    writeComposerDraft(scope(), "느린 네트워크", []);
    expect(filesWith("느린 네트워크")).toBe(0);
    const back = readComposerDraft(scope());
    expect(back.text).toBe("느린 네트워크");
    noteSideChat({ id });
    writeComposerDraft(scope(), back.text, back.bindings);
    expect(filesWith("느린 네트워크")).toBe(1);
    expect(readComposerDraft(scope()).text).toBe("느린 네트워크");
  });

  it("오프라인이라 종류를 몰라도, 이미 적힌 글이 있는 보통 곁가지는 계속 적는다", () => {
    noteSideChat({ id });
    writeComposerDraft(scope(), "어제 쓴 글", []);
    // 앱을 다시 켜면 종류를 모른다: 같은 파일을 새 id의 자리로 옮겨 흉내 낸다.
    const next = `${id}-restarted`;
    for (const [path, text] of [...files]) files.set(path.replace(id, next), text);
    id = next;
    expect(sideChatKind(id)).toBe("unknown");
    expect(readComposerDraft(scope()).text).toBe("어제 쓴 글");
    writeComposerDraft(scope(), "오늘 고친 글", []);
    expect(filesWith("오늘 고친 글")).toBe(1);
  });

  it("봇의 본 대화에 쓰던 옛 글을 곁가지로 옮기지 않는다", () => {
    const main = { ...scope(), threadKey: "bot:bot-1", sideThreadId: undefined };
    writeComposerDraft(main, "본 대화의 글", []);
    expect(readComposerDraft(scope()).text).toBe("");
    expect(readComposerDraft(main).text).toBe("본 대화의 글");
  });
});

describe("보내는 글", () => {
  let root: Root | undefined;
  const notDelivered = vi.fn();
  let end: ReturnType<typeof useSideChatEnd>;
  let answer = deferred<unknown>();
  let returned: string | undefined;
  let session = SESSION;
  const kept = { current: [] as readonly string[] };
  const asked: string[] = [];
  /** 끝난 화면. 돌려받은 글만 본다. */
  function Ended() {
    returned = useReturnedText(id, scope(), kept);
    useForgetSideChatEnd(id);
    return null;
  }
  /** `head`: 대화가 있는지 물었을 때의 오류. 404로 거절된 글은 다른 까닭일 수도 있다. */
  function setUp(status?: number, head?: string, quotes: { comment?: string }[] = []) {
    notDelivered.mockClear();
    answer.resolve({ seq: 1 });
    answer = deferred();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    clearUnsentSends();
    files.clear();
    configureUnsentSends({
      request: async (proc: string, _body: unknown, _options: unknown, spaceId: string) => {
        asked.push(proc);
        // 다른 공간에 물으면 있는 대화도 없다고 한다.
        const code = proc === "threads/head" && spaceId === "space-1" ? head : "NOT_FOUND";
        if (!code) return { cursor: 1 };
        if (!status) return answer.promise;
        throw Object.assign(new Error("거절한 까닭"), { status, code });
      },
      upload: async () => ({ id: "x" }),
      scope: () => session,
      serverReachable: () => true,
      passwordChanging: () => false,
      disk: outboxDisk,
      errorText: (error: unknown) => (error as Error).message,
      notDelivered,
    } as never);
    restoreUnsentSends();
    let feedback!: ReturnType<typeof useThreadFeedback>;
    let nonce = 0;
    function Open() {
      useKeptComments(kept, quotes);
      return null;
    }
    // 같은 대화를 연 화면이 둘일 수 있다.
    function Probe() {
      feedback = useThreadFeedback(id, () => `nonce-${id}-${++nonce}`);
      end = useSideChatEnd(id);
      return end ? [1, 2].map((key) => createElement(Ended, { key })) : createElement(Open);
    }
    act(() => root?.unmount());
    root = createRoot(document.createElement("div"));
    act(() => root?.render(createElement(Probe)));
    return async (leave = false, texts = [[id, "보낸 말"]]) => {
      const attempts = texts.map(([sideThreadId, text]) =>
        feedback.sendAttempt({
          originThreadKey: sideThreadId!,
          sideThreadId,
          displayText: text!,
          replyPreview: null,
          botTarget: "bot-1",
          reroutedToGroup: false,
          plan: resolveComposerSendPlan({ text: text!, mentions: [], hasAttachments: false }),
          attachments: [],
          expectedThreadId: sideThreadId,
        }),
      );
      if (leave) act(() => root?.unmount());
      const sent = Promise.all(attempts.map((attempt) => feedback.send(attempt)));
      await act(async () => void (status ? await sent : undefined));
      return attempts[0]!.state;
    };
  }

  it.each([
    ["끝난 대화라 거절됨", 404, "refused"],
    ["저장을 거절함", 409, "failed"],
    ["보내는 중", undefined, "pending"],
  ])("임시 대화에서는 폰에 적지 않는다: %s", async (_label, status, state) => {
    noteSideChat({ id, temporaryUntil: UNTIL });
    const send = setUp(status);
    expect(await send()).toBe(state);
    expect(filesWith("보낸 말") + filesWith("거절한 까닭")).toBe(0);
  });

  it("종류를 모르는 동안 보낸 글은 보통 곁가지로 확인되면 적는다", async () => {
    const send = setUp();
    await send();
    expect(filesWith("보낸 말")).toBe(0);
    noteSideChat({ id });
    act(() => saveUnsentSends());
    expect(filesWith("보낸 말")).toBe(1);
    // 앱을 다시 켜면 종류를 잊는다. 적힌 글은 보통 곁가지의 것이라, 404에 첨부까지 버리면 안 된다.
    const saved = [...files].map((file) => file.map((text) => text.replaceAll(id, `${id}-again`)));
    clearUnsentSends();
    for (const [path, text] of saved) files.set(path!, text!);
    restoreUnsentSends();
    expect(sideChatKind(`${id}-again`)).toBe("ordinary");
  });

  it.each([
    ["지워진 임시 대화", UNTIL, "NOT_FOUND", "elsewhere"],
    ["대화는 있음(연결이 끊긴 커넥터를 부름)", UNTIL, undefined, undefined],
    ["대화가 있는지 물어볼 수 없음", UNTIL, "SERVICE_UNAVAILABLE", undefined],
    ["지워진 보통 곁가지", null, "NOT_FOUND", undefined],
  ])("404로 거절된 글로 끝난 것을 안다: %s", async (_label, temporaryUntil, head, expected) => {
    noteSideChat({ id, temporaryUntil });
    await setUp(404, head)();
    expect(end).toBe(expected);
    expect(notDelivered).toHaveBeenCalledTimes(expected ? 0 : 1);
    if (expected)
      await vi.waitFor(() =>
        expect(dismissThreadNotifications).toHaveBeenCalledWith({ threadId: id }),
      );
    // 끝난 화면을 떠났다 다시 열면 서버에 다시 묻는다.
    setUp();
    expect(end).toBeUndefined();
  });

  it("보내는 사이 계정이 바뀌면 앞 계정의 대화를 새 계정으로 묻지 않는다", async () => {
    await setUp()();
    session = { ...SESSION, userId: "user-b" };
    asked.length = 0;
    await act(async () => answer.reject({ code: "NOT_FOUND" }));
    session = SESSION;
    expect(asked).toEqual([]);
  });

  it("화면을 떠난 뒤 대화가 끝나면, 돌려줄 자리가 없는 글을 모두 창 하나에 담는다", async () => {
    // 안드로이드는 새 창을 띄우면 앞 창을 닫는다. 끝난 대화가 둘이어도 하나여야 한다.
    const texts = [
      [id, "첫째"],
      [`${id}-2`, "다른 대화"],
      [id, "둘째"],
    ];
    await setUp(404, "NOT_FOUND")(true, texts);
    const error = "This chat was deleted or is no longer available.";
    expect(notDelivered.mock.calls).toMatchObject([[{ error }, "첫째\n\n다른 대화\n\n둘째"]]);
    expect(hasUnsentSends()).toBe(false);
    setUp();
    expect(end).toBeUndefined();
  });

  it("끝난 대화의 거절된 글은 보낸 차례대로, 쓰던 글과 함께 돌려준다", async () => {
    noteSideChat({ id, temporaryUntil: UNTIL });
    const send = setUp(404, "NOT_FOUND");
    writeComposerDraft(scope(), "쓰던 말", []);
    const texts = ["첫째", "둘째", "셋째"];
    await send(
      false,
      texts.map((text) => [id, text]),
    );
    expect(returned).toBe("첫째\n\n둘째\n\n셋째\n\n쓰던 말");
    expect(hasUnsentSends()).toBe(false);
    expect(filesWith("째") + filesWith("쓰던 말")).toBe(0);
  });

  it("끝날 때 보내는 중이던 글은 결과를 기다렸다가, 먼저 거절된 글 뒤에 돌려준다", async () => {
    noteSideChat({ id, temporaryUntil: UNTIL });
    const send = setUp(undefined, "NOT_FOUND");
    for (const text of ["첫째", "둘째"]) {
      if (text === "둘째") await act(async () => answer.reject({ status: 409 }));
      answer = deferred();
      await send(false, [[id, text]]);
    }
    act(() => endSideChat(id, "here"));
    act(() => endSideChat(id));
    expect(end).toBe("here");
    expect([returned, hasUnsentSends()]).toEqual(["첫째", true]);
    await act(async () => answer.reject({ status: 404, code: "NOT_FOUND" }));
    expect([returned, hasUnsentSends()]).toEqual(["첫째\n\n둘째", false]);
  });

  it("보낼 준비만 한 인용의 댓글은 보낸 글 뒤, 쓰던 글 앞에 한 번만 돌려준다", async () => {
    noteSideChat({ id, temporaryUntil: UNTIL });
    const quotes = [{ comment: " 댓글 " }, {}, { comment: "다른 댓글" }];
    const send = setUp(undefined, "NOT_FOUND", quotes);
    writeComposerDraft(scope(), "쓰던 말", []);
    await send();
    act(() => endSideChat(id));
    expect(returned).toBe("댓글\n\n다른 댓글\n\n쓰던 말");
    await act(async () => answer.reject({ status: 404, code: "NOT_FOUND" }));
    expect(returned).toBe("보낸 말\n\n댓글\n\n다른 댓글\n\n쓰던 말");
    expect(filesWith("댓글")).toBe(0);
  });
});

describe("직접 끝내기", () => {
  it.each([
    ["받음", undefined, "here"],
    ["이미 없는 대화", "NOT_FOUND", "elsewhere"],
    ["거절함", "INTERNAL_SERVER_ERROR", undefined],
  ])("서버가 %s", async (_label, code, expected) => {
    const failed = vi.fn();
    const request = async () => {
      if (code) throw Object.assign(new Error(code), { code });
    };
    let end: ReturnType<typeof useSideChatEnd>;
    const Probe = () => void (end = useSideChatEnd(id));
    act(() => createRoot(document.createElement("div")).render(createElement(Probe)));
    const closed = act(() => closeSideChat(id, request, failed));
    await (expected ? closed : expect(closed).rejects.toThrow());
    expect(end).toBe(expected);
    expect(failed).toHaveBeenCalledTimes(expected ? 0 : 1);
  });

  it.each([
    ["here", "", true, true, "Deleted"],
    ["here", "돌려줄 글", true, false, "Deleted"],
    ["here", undefined, true, false, "Deleted"],
    ["here", "", false, false, "Deleted"],
    ["elsewhere", "", true, false, "This chat was deleted or is no longer available."],
  ] as const)("%s, 글 %j, 앞에 보임 %s: 닫기 %s, %s", (how, text, focused, leaves, message) => {
    expect(leavesEndedChat(how, text, focused)).toBe(leaves);
    expect(endedChatText(how)).toBe(message);
  });
});
