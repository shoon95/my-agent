// @vitest-environment jsdom

import { resolveComposerSendPlan } from "@rakazo/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { files } from "../composer/composer-disk.test-support";
import {
  composerDraftScope,
  readComposerDraft,
  writeComposerDraft,
} from "../composer/composer-draft";
import { outboxDisk } from "./send/outbox-disk";
import {
  clearUnsentSends,
  configureUnsentSends,
  restoreUnsentSends,
  saveUnsentSends,
  useThreadFeedback,
} from "./send/thread-feedback";
import { noteSideChat, shownSideChatKind, sideChatKind } from "./side-chat-kind";

vi.mock("../api/api", () => ({ currentApiBase: () => "https://api.example.test" }));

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
  const scope = () => composerDraftScope("user-a", "bot-1", undefined, id, id)!;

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
  function setUp(status?: number) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    clearUnsentSends();
    files.clear();
    configureUnsentSends({
      request: () =>
        status
          ? Promise.reject(Object.assign(new Error("거절한 까닭"), { status }))
          : new Promise(() => {}),
      upload: async () => ({ id: "x" }),
      scope: () => SESSION,
      serverReachable: () => true,
      passwordChanging: () => false,
      disk: outboxDisk,
      errorText: (error: unknown) => (error as Error).message,
      notDelivered: () => {},
    } as never);
    restoreUnsentSends();
    let feedback!: ReturnType<typeof useThreadFeedback>;
    function Probe() {
      feedback = useThreadFeedback(id, () => `nonce-${id}`);
      return null;
    }
    act(() => createRoot(document.createElement("div")).render(createElement(Probe)));
    return async () => {
      const attempt = feedback.sendAttempt({
        originThreadKey: id,
        sideThreadId: id,
        displayText: "보낸 말",
        replyPreview: null,
        botTarget: "bot-1",
        reroutedToGroup: false,
        plan: resolveComposerSendPlan({ text: "보낸 말", mentions: [], hasAttachments: false }),
        attachments: [],
        expectedThreadId: id,
      });
      const sent = feedback.send(attempt);
      await act(async () => void (status ? await sent : undefined));
      return attempt.state;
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
  });
});
