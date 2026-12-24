// @vitest-environment jsdom

import { resolveComposerSendPlan } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { act, Suspense, startTransition, use, useLayoutEffect } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finishIncomingShare,
  releaseIncomingShareFiles,
  retryIncomingShare,
  takeIncomingShare,
} from "../../composer/incoming-share";
import type { PickedAttachment } from "../../composer/pick-attachments";
import { pickDocuments, readDroppedFiles, readSharedFiles } from "../../composer/pick-attachments";
import { useIncomingShareImport, useThreadAttachments } from "./thread-attachments";
import {
  clearUnsentSends,
  configureUnsentSends,
  restoreUnsentSends,
  sendWaitingMessages,
  useThreadFeedback,
} from "./thread-feedback";

const sessionCaches = vi.hoisted(() => [] as Array<() => void>);
const fileDrop = vi.hoisted(() => ({
  onDrop: undefined as
    | undefined
    | ((drop: { files: unknown[]; skipped: Array<{ name: string; reason: string }> }) => void),
}));
const phone = vi.hoisted(() => ({ scanner: true }));
vi.mock("../../composer/document-scan", () => ({
  get documentScanSupported() {
    return phone.scanner;
  },
  scannerName: () => "Document scanner",
}));
vi.mock("../../api/session", () => ({
  registerSessionDiskCache: (clear: () => void) => sessionCaches.push(clear),
}));

vi.mock("../../composer/pick-attachments", () => ({
  pickDocuments: vi.fn(),
  pickFromLibrary: vi.fn(),
  readDroppedFiles: vi.fn(),
  readSharedFiles: vi.fn(),
  takePhoto: vi.fn(),
}));
vi.mock("../../composer/use-file-drop", () => ({
  useFileDrop: (_key: unknown, onDrop: NonNullable<typeof fileDrop.onDrop>) => {
    fileDrop.onDrop = onDrop;
  },
}));
const drafts = vi.hoisted(() => new Map<string, string>());
const disk = vi.hoisted(() => ({ full: false, unsaved: new Map<string, string>() }));
vi.mock("../../composer/composer-draft", () => ({
  readComposerDraft: (scope?: object) => {
    const chat = JSON.stringify(scope);
    return { text: disk.unsaved.get(chat) ?? drafts.get(chat) ?? "" };
  },
  writeComposerDraft: (scope: object, text: string) => {
    const chat = JSON.stringify(scope);
    disk.unsaved.delete(chat);
    (disk.full ? disk.unsaved : drafts).set(chat, text);
    return !disk.full;
  },
  saveUnsavedDraft: (scope: object) => {
    const chat = JSON.stringify(scope);
    drafts.set(chat, disk.unsaved.get(chat) ?? drafts.get(chat) ?? "");
    disk.unsaved.delete(chat);
  },
}));
vi.mock("../../composer/incoming-share", () => ({
  finishIncomingShare: vi.fn(),
  isIncomingShareCurrent: vi.fn(() => true),
  releaseIncomingShareFiles: vi.fn(),
  retryIncomingShare: vi.fn(),
  takeIncomingShare: vi.fn(),
}));
vi.mock("../../api/user-error", () => ({ errorText: (_: unknown, fallback: string) => fallback }));
vi.mock("../../platform/monitoring", () => ({ reportMobileError: vi.fn() }));
const app = vi.hoisted(() => new Set<(state: string) => void>());
vi.mock("../../platform/app-foreground", () => ({
  isAppVisible: () => true,
  subscribeAppVisible: () => () => undefined,
  subscribeAppState: (listener: (state: string) => void) => {
    app.add(listener);
    return () => app.delete(listener);
  },
}));

let root: Root;
let attachments: ReturnType<typeof useThreadAttachments>;
/** The import probe's state as last committed; a render React discards does not change it. */
let committedAttachments: ReturnType<typeof useThreadAttachments>;

/** A chat reopened after leaving it: a fresh screen instance on a fresh root. */
function mount(node: React.ReactNode) {
  root = createRoot(document.createElement("div"));
  act(() => root.render(node));
}

function unmount() {
  act(() => root.unmount());
}

function Probe({
  botId,
  draftScope,
  uploadConfig,
}: {
  botId: string;
  draftScope?: { apiBase: string; userId: string; threadKey: string };
  uploadConfig?: { maxUploadSizeBytes?: number; maxAttachmentsPerMessage?: number };
}) {
  const chat = { botId, readOnly: false, focused: true };
  attachments = useThreadAttachments({ ...chat, uploadConfig, draftScope });
  return null;
}

const account = {
  apiBase: "https://example.test",
  userId: "user-1",
  spaceId: null,
  cacheSession: "session",
};
const defaultUploadConfig = {};
const twoAttachments = { maxAttachmentsPerMessage: 2 };

function ImportProbe({
  botId,
  focused = true,
  readOnly = false,
  uploadConfig = defaultUploadConfig,
}: {
  botId: string;
  focused?: boolean;
  readOnly?: boolean;
  uploadConfig?: { maxAttachmentsPerMessage?: number };
}) {
  attachments = useThreadAttachments({
    botId,
    readOnly: false,
    focused,
    uploadConfig,
    draftScope: { apiBase: "https://example.test", userId: "user-1", threadKey: botId },
  });
  useIncomingShareImport({
    attachments,
    focused,
    readOnly,
    threadKey: botId,
    uploadConfig,
  });
  const current = attachments;
  useLayoutEffect(() => {
    committedAttachments = current;
  });
  return null;
}

function attachment(id: string, threadKey: string): PickedAttachment & { threadKey: string } {
  return { id, name: `${id}.txt`, mimeType: "text/plain", uri: `file:///${id}.txt`, threadKey };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  phone.scanner = true;
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

it("counts a read that settles before the next render against the attachment limit", async () => {
  function picked(id: string): PickedAttachment {
    return { id, name: `${id}.txt`, mimeType: "text/plain", uri: `file:///${id}.txt` };
  }
  function pending(id: string) {
    return { ...picked(id), threadKey: "bot-a" };
  }
  act(() => root.render(<Probe botId="bot-a" />));
  act(() => attachments.setPendingAttachments([pending("a1"), pending("a2"), pending("a3")]));
  type PickResult = {
    attachments: PickedAttachment[];
    skipped: Array<{ name: string; reason: string }>;
  };
  const settleFirst = deferred<PickResult>();
  const settleSecond = deferred<PickResult>();
  vi.mocked(pickDocuments).mockReturnValueOnce(settleFirst.promise);
  vi.mocked(pickDocuments).mockReturnValueOnce(settleSecond.promise);
  act(() => attachments.attachFrom("file"));
  act(() => attachments.attachFrom("file"));

  // Both reads settle in the same task, before React commits the first one's attachments.
  await act(async () => {
    settleFirst.resolve({ attachments: [picked("d1")], skipped: [] });
    settleSecond.resolve({ attachments: [picked("d2")], skipped: [] });
  });

  expect(attachments.activePendingAttachments.map((item) => item.id).sort()).toEqual([
    "a1",
    "a2",
    "a3",
    "d1",
  ]);
  // Before the fix there was no notice at all.
  expect(attachments.attachmentNotice).toBe("Skipped d2.txt (max 4 attachments)");
});

it("offers the document scanner only on a phone that has it", () => {
  const offered = () => attachments.attachActions.map((action) => action.id);
  mount(<Probe botId="bot-a" />);
  expect(offered()).toEqual(["library", "camera", "scan", "file"]);
  unmount();
  phone.scanner = false;
  mount(<Probe botId="bot-a" />);
  expect(offered()).toEqual(["library", "camera", "file"]);
});

it("never lands a file picked in a bot's shared chat in its private chat", async () => {
  const scope = (threadKey: string) => ({
    apiBase: "https://example.test",
    userId: "user-1",
    threadKey,
  });
  const picked = deferred<{
    attachments: PickedAttachment[];
    skipped: Array<{ name: string; reason: string }>;
  }>();
  vi.mocked(pickDocuments).mockReturnValueOnce(picked.promise);
  mount(<Probe botId="bot-mode" draftScope={scope("bot:bot-mode:shared")} />);
  act(() => attachments.attachFrom("file"));
  // The bot switches to private chats while the picker is open: same bot, another chat.
  act(() => root.render(<Probe botId="bot-mode" draftScope={scope("bot:bot-mode:private")} />));
  await act(async () => {
    picked.resolve({
      attachments: [{ id: "p1", name: "p1.txt", mimeType: "text/plain", uri: "file:///p1.txt" }],
      skipped: [],
    });
  });
  expect(attachments.pendingAttachments).toEqual([]);
  expect(attachments.activePendingAttachments).toEqual([]);
});

it("keeps a chat's unsent attachments when the chat is left and reopened", () => {
  const scope = { apiBase: "https://example.test", userId: "user-1", threadKey: "bot-a" };
  mount(<Probe botId="bot-a" draftScope={scope} />);
  act(() => attachments.setPendingAttachments([attachment("a1", "bot-a")]));
  unmount();

  mount(<Probe botId="bot-a" draftScope={scope} />);

  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["a1"]);

  // Another chat, or another account in the same chat, starts without them.
  unmount();
  mount(<Probe botId="bot-b" draftScope={{ ...scope, threadKey: "bot-b" }} />);
  expect(attachments.activePendingAttachments).toEqual([]);
  unmount();
  mount(<Probe botId="bot-a" draftScope={{ ...scope, userId: "user-2" }} />);
  expect(attachments.activePendingAttachments).toEqual([]);
});

it("받지 않는 대화를 지나온 공유 파일은 사라지지 않고, 그 봇의 본 대화에 들어간다", async () => {
  const share = {
    text: "",
    files: [{ uri: "file:///a1.txt", name: "a1.txt", mimeType: "text/plain" }],
    arrivedAt: Date.now(),
    generation: 1,
  };
  vi.mocked(takeIncomingShare).mockClear().mockReturnValueOnce(share);
  vi.mocked(readSharedFiles).mockResolvedValueOnce({
    attachments: [attachment("a1", "bot-temporary")],
    skipped: [],
    failedFiles: [],
    sources: [share.files[0]!.uri],
  });
  mount(<ImportProbe botId="bot-temporary" readOnly />);
  expect(takeIncomingShare).not.toHaveBeenCalled();
  unmount();
  mount(<ImportProbe botId="bot-temporary" />);
  await act(async () => {});
  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["a1"]);
});

it("keeps the iOS share copy until its attachment is sent or removed", async () => {
  const files = [{ uri: "file:///group/a1.txt", name: "a1.txt", mimeType: "text/plain" }];
  vi.mocked(takeIncomingShare).mockReturnValueOnce({
    text: "",
    files,
    arrivedAt: Date.now(),
    generation: 1,
  });
  vi.mocked(readSharedFiles).mockResolvedValueOnce({
    attachments: [attachment("s1", "bot-c")],
    skipped: [],
    failedFiles: [],
    sources: [files[0]!.uri],
  });
  mount(<ImportProbe botId="bot-c" />);

  await act(async () => {});

  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["s1"]);
  expect(releaseIncomingShareFiles).toHaveBeenCalledWith([]);

  act(() =>
    attachments.setPendingAttachments((current) => current.filter((item) => item.id !== "s1")),
  );

  expect(releaseIncomingShareFiles).toHaveBeenCalledWith([
    { uri: "file:///group/a1.txt", name: "", mimeType: null },
  ]);
});

describe("a share that Android gives again until it is done", () => {
  let feedback: ReturnType<typeof useThreadFeedback>;
  let nonce = 0;
  /** What the queue does with a message: whether it can be saved and whether it goes out. */
  const queue = { full: false, online: false, upload: deferred<{ id: string }>() };

  function Chat({ botId }: { botId: string }) {
    feedback = useThreadFeedback(botId, () => `nonce-${++nonce}`);
    return <ImportProbe botId={botId} />;
  }
  async function open(botId: string) {
    mount(<Chat botId={botId} />);
    await act(async () => {});
  }
  function share(generation: number, text: string, names: string[], unread: string[] = []) {
    const file = (name: string) => ({ uri: `content://${name}`, name, mimeType: null });
    const files = [...names, ...unread].map(file);
    const taken = { text, files, arrivedAt: Date.now(), generation };
    vi.mocked(takeIncomingShare).mockReturnValueOnce(taken);
    vi.mocked(readSharedFiles).mockResolvedValueOnce({
      attachments: names.map(picked),
      skipped: unread.map((name) => ({ name, reason: "could not read" })),
      failedFiles: unread.map(file),
      sources: names.map((name) => file(name).uri),
    });
    return taken;
  }
  const drop = (id: string) =>
    act(() => attachments.setPendingAttachments((all) => all.filter((item) => item.id !== id)));
  /** Queues every attachment and empties the composer, as sending a message does. */
  const send = () =>
    act(async () => {
      const attempt = feedback.sendAttempt({
        originThreadKey: "chat",
        displayText: "",
        replyPreview: null,
        botTarget: "chat",
        reroutedToGroup: false,
        plan: resolveComposerSendPlan({ text: "", mentions: [], hasAttachments: true }),
        attachments: attachments.activePendingAttachments,
      });
      attachments.setPendingAttachments([]);
      void feedback.send(attempt);
      await flush();
    });

  beforeEach(() => {
    vi.mocked(finishIncomingShare).mockClear();
    Object.assign(queue, { full: false, online: false, upload: deferred<{ id: string }>() });
    configureUnsentSends({
      request: async () => ({ seq: 1 }),
      upload: () => queue.upload.promise,
      scope: () => account,
      serverReachable: () => queue.online,
      passwordChanging: () => false,
      errorText: String,
      notDelivered: () => {},
      disk: {
        admit({ payload }) {
          if (queue.full) throw new Error("No space left on device");
          payload.attachments = payload.attachments.map((item) => ({ ...item, uri: "outbox/0" }));
          return true;
        },
        save: () => {},
        forget: () => {},
        load: () => [],
        clear: () => {},
      },
    });
    restoreUnsentSends();
  });
  afterEach(async () => {
    disk.full = false;
    // The queue sends one message at a time, so an upload left open would hold up the next test's.
    queue.upload.resolve({ id: "artifact" });
    await act(flush);
    act(() => clearUnsentSends());
  });

  it("is done when its text is saved, and kept while the phone cannot save it", async () => {
    const text = share(11, "An article.", []);
    await open("bot-text");
    expect(finishIncomingShare).toHaveBeenCalledExactlyOnceWith(text);
    unmount();

    disk.full = true;
    share(12, "Another.", ["f1"]);
    await open("bot-text");
    expect(attachments.sharedText).toBe("An article.\n\nAnother.");
    drop("f1");
    expect(finishIncomingShare).toHaveBeenCalledOnce();
  });

  it("is done when its last file is removed, whichever read brought it", async () => {
    share(13, "", ["g1", "g2"], ["g3"]);
    await open("bot-g");
    drop("g1");
    unmount();
    const rest = share(13, "", ["g3"]);
    await open("bot-g");
    drop("g3");
    expect(finishIncomingShare).not.toHaveBeenCalled();
    drop("g2");
    expect(finishIncomingShare).toHaveBeenCalledOnce();
    expect(vi.mocked(finishIncomingShare).mock.lastCall?.[0].generation).toBe(rest.generation);
  });

  it("is done when all that could be read is sent, but not when nothing could be", async () => {
    share(14, "", [], ["h1", "h2"]);
    await open("bot-h");
    expect(finishIncomingShare).not.toHaveBeenCalled();
    unmount();
    share(14, "", ["h1"], ["h2"]);
    await open("bot-h");
    expect(finishIncomingShare).not.toHaveBeenCalled();
    await send();
    expect(finishIncomingShare).toHaveBeenCalledOnce();
  });

  it("is done once the queue has saved its message, however long the upload takes", async () => {
    queue.online = true;
    share(15, "", ["i1"]);
    await open("bot-i");
    await send();
    expect(finishIncomingShare).toHaveBeenCalledOnce();
  });

  it("is kept until a message the queue could not save has been delivered", async () => {
    queue.full = true;
    share(16, "", ["j1"]);
    await open("bot-j");
    await send();
    expect(finishIncomingShare).not.toHaveBeenCalled();
    queue.online = true;
    await act(async () => {
      void sendWaitingMessages();
      await flush();
    });
    expect(finishIncomingShare).not.toHaveBeenCalled();
    await act(async () => {
      queue.upload.resolve({ id: "artifact" });
      await flush();
    });
    expect(finishIncomingShare).toHaveBeenCalledOnce();
  });
});

it("restores the destination chat's draft on a warm link to another chat", () => {
  const scope = (threadKey: string) => ({
    apiBase: "https://example.test",
    userId: "user-7",
    threadKey,
  });
  mount(<Probe botId="bot-b" draftScope={scope("bot-b")} />);
  act(() => attachments.setPendingAttachments([attachment("b1", "bot-b")]));
  unmount();

  mount(<Probe botId="bot-a" draftScope={scope("bot-a")} />);
  act(() => attachments.setPendingAttachments([attachment("a1", "bot-a")]));
  // A warm deep link reuses the mounted screen with the other chat's parameters.
  act(() => root.render(<Probe botId="bot-b" draftScope={scope("bot-b")} />));

  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["b1"]);
});

it("drops the skipped-file notice on a warm link to another chat", async () => {
  const scope = (threadKey: string) => ({
    apiBase: "https://example.test",
    userId: "user-8",
    threadKey,
  });
  vi.mocked(pickDocuments).mockResolvedValueOnce({
    attachments: [],
    skipped: [{ name: "big.zip", reason: "over 25 MB" }],
  });
  mount(<Probe botId="bot-a" draftScope={scope("bot-a")} />);
  await act(async () => attachments.attachFrom("file"));
  expect(attachments.attachmentNotice).not.toBeNull();

  act(() => root.render(<Probe botId="bot-b" draftScope={scope("bot-b")} />));

  expect(attachments.attachmentNotice).toBeNull();
});

it("clears retained drafts and share copies on a session change", async () => {
  const files = [{ uri: "file:///group/s1.txt", name: "s1.txt", mimeType: "text/plain" }];
  vi.mocked(takeIncomingShare).mockReturnValueOnce({
    text: "",
    files,
    arrivedAt: Date.now(),
    generation: 1,
  });
  vi.mocked(readSharedFiles).mockResolvedValueOnce({
    attachments: [attachment("s1", "bot-d")],
    skipped: [],
    failedFiles: [],
    sources: [files[0]!.uri],
  });
  mount(<ImportProbe botId="bot-d" />);
  await act(async () => {});
  unmount();
  vi.mocked(releaseIncomingShareFiles).mockClear();

  expect(sessionCaches).toHaveLength(1);
  act(() => sessionCaches[0]!());

  mount(<ImportProbe botId="bot-d" />);
  await act(async () => {});
  expect(attachments.activePendingAttachments).toEqual([]);
  expect(releaseIncomingShareFiles).toHaveBeenCalledWith([
    { uri: "file:///group/s1.txt", name: "", mimeType: null },
  ]);
});

type Read = {
  attachments: PickedAttachment[];
  skipped: Array<{ name: string; reason: string }>;
};
function picked(id: string): PickedAttachment {
  return { id, name: `${id}.txt`, mimeType: "text/plain", uri: `file:///${id}.txt` };
}
/** A share of two files whose read waits until the returned function settles it. */
function slowShare() {
  const files = ["s1", "s2"].map((id) => ({
    uri: `file:///group/${id}.txt`,
    name: `${id}.txt`,
    mimeType: "text/plain",
  }));
  vi.mocked(takeIncomingShare).mockReturnValueOnce({
    text: "",
    files,
    arrivedAt: Date.now(),
    generation: 1,
  });
  let settle!: () => void;
  vi.mocked(readSharedFiles).mockReturnValueOnce(
    new Promise((resolve) => {
      settle = () =>
        resolve({
          attachments: [picked("s1"), picked("s2")],
          skipped: [],
          failedFiles: [],
          sources: files.map((file) => file.uri),
        });
    }),
  );
  return { files, settle: () => settle() };
}

it("checks for a share when the already mounted chat regains focus", () => {
  mount(<ImportProbe botId="bot-share-focus" focused={false} />);
  expect(takeIncomingShare).not.toHaveBeenCalled();
  act(() => root.render(<ImportProbe botId="bot-share-focus" />));
  expect(takeIncomingShare).toHaveBeenCalledExactlyOnceWith("bot-share-focus");
});

it("keeps shared text apart from the typed draft, for its chat, until it is removed", async () => {
  const shareText = (text: string) => {
    const share = { text, files: [], arrivedAt: Date.now(), generation: 1 };
    vi.mocked(takeIncomingShare).mockReturnValueOnce(share);
    const read = { attachments: [], skipped: [], failedFiles: [], sources: [] };
    vi.mocked(readSharedFiles).mockResolvedValueOnce(read);
  };
  shareText("An article.");
  await act(async () => mount(<ImportProbe botId="bot-words" />));
  expect(attachments.sharedText).toBe("An article.");
  // It counts as part of the draft, and what the person typed is left alone.
  expect(attachments.draftIds).toEqual(["An article."]);
  const typed = { apiBase: "https://example.test", userId: "user-1", threadKey: "bot-words" };
  expect(drafts.has(JSON.stringify(typed))).toBe(false);
  await act(async () => root.render(<ImportProbe botId="bot-other" />));
  expect(attachments.sharedText).toBe("");
  unmount();

  // Shared again after the app was closed: both are waiting, and removing leaves nothing.
  shareText("Another.");
  await act(async () => mount(<ImportProbe botId="bot-words" />));
  expect(attachments.sharedText).toBe("An article.\n\nAnother.");
  act(() => attachments.setSharedText(""));
  expect(attachments.sharedText).toBe("");
  unmount();
  await act(async () => mount(<ImportProbe botId="bot-words" />));
  expect(attachments.sharedText).toBe("");
});

it("saves shared text that could not be saved when the app or the chat is left", async () => {
  const saved = (botId: string) =>
    drafts.get(
      JSON.stringify({
        apiBase: "https://example.test",
        userId: "user-1:shared",
        threadKey: botId,
      }),
    );
  const share = async (text: string) => {
    disk.full = true;
    act(() => attachments.setSharedText(text));
    disk.full = false;
  };
  await act(async () => mount(<ImportProbe botId="bot-full" />));
  await share("One");
  expect(saved("bot-full")).toBeUndefined();
  for (const listener of app) listener("background");
  expect(saved("bot-full")).toBe("One");

  await share("Two");
  await act(async () => root.render(<ImportProbe botId="bot-full-2" />));
  expect(saved("bot-full")).toBe("Two");
  await share("Three");
  unmount();
  expect(saved("bot-full-2")).toBe("Three");
});

it("does not bring back shared text another screen of the chat sent or changed", async () => {
  const saved = JSON.stringify({
    apiBase: "https://example.test",
    userId: "user-1:shared",
    threadKey: "bot-twice",
  });
  for (const later of ["", "Newer"]) {
    await act(async () => mount(<ImportProbe botId="bot-twice" />));
    const first = root;
    disk.full = true;
    act(() => attachments.setSharedText("Older"));
    disk.full = false;
    await act(async () => mount(<ImportProbe botId="bot-twice" />));
    expect(attachments.sharedText).toBe("Older");
    act(() => attachments.setSharedText(later));
    for (const listener of app) listener("background");
    expect(drafts.get(saved)).toBe(later);
    unmount();
    act(() => first.unmount());
    expect(drafts.get(saved)).toBe(later);
  }
});

it("holds a share import to the attachment limit when a picker opened before it settles first", async () => {
  const settlePicker = deferred<Read>();
  vi.mocked(pickDocuments).mockReturnValueOnce(settlePicker.promise);
  // The picker opens before the share is taken; the new limits then start the import.
  mount(<ImportProbe botId="bot-share-picker" />);
  act(() => attachments.attachFrom("file"));
  const share = slowShare();
  act(() => root.render(<ImportProbe botId="bot-share-picker" uploadConfig={twoAttachments} />));

  await act(async () =>
    settlePicker.resolve({ attachments: [picked("d1"), picked("d2")], skipped: [] }),
  );
  await act(async () => share.settle());

  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["d1", "d2"]);
  expect(attachments.attachmentNotice).toBe(
    "Skipped s1.txt (max 2 attachments), s2.txt (max 2 attachments)",
  );
  // Files left out by the limit give their share copies back.
  expect(releaseIncomingShareFiles).toHaveBeenLastCalledWith(share.files);
});

it("holds a share import to the attachment limit when files are dropped during it", async () => {
  const share = slowShare();
  mount(<ImportProbe botId="bot-share-drop" uploadConfig={twoAttachments} />);
  vi.mocked(readDroppedFiles).mockResolvedValueOnce({
    attachments: [picked("d1"), picked("d2")],
    skipped: [],
  });

  await act(async () => fileDrop.onDrop?.({ files: [], skipped: [] }));
  await act(async () => share.settle());

  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["d1", "d2"]);
  expect(attachments.attachmentNotice).toBe(
    "Skipped s1.txt (max 2 attachments), s2.txt (max 2 attachments)",
  );
});

it("keeps the share copy an earlier unsent attachment still uses when a later share overflows", async () => {
  const files = [{ uri: "file:///group/same.txt", name: "same.txt", mimeType: "text/plain" }];
  vi.mocked(takeIncomingShare).mockReturnValueOnce({
    text: "",
    files,
    arrivedAt: Date.now(),
    generation: 1,
  });
  vi.mocked(readSharedFiles).mockResolvedValueOnce({
    attachments: [picked("e1")],
    skipped: [],
    failedFiles: [],
    sources: [files[0]!.uri],
  });
  mount(<ImportProbe botId="bot-share-reuse" uploadConfig={twoAttachments} />);
  await act(async () => {});
  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["e1"]);
  unmount();

  // A later share reuses the file name, so its copy has the same URI as e1's.
  vi.mocked(takeIncomingShare).mockReturnValueOnce({
    text: "",
    files,
    arrivedAt: Date.now(),
    generation: 2,
  });
  let settle!: () => void;
  vi.mocked(readSharedFiles).mockReturnValueOnce(
    new Promise((resolve) => {
      settle = () =>
        resolve({
          attachments: [picked("s1")],
          skipped: [],
          failedFiles: [],
          sources: [files[0]!.uri],
        });
    }),
  );
  vi.mocked(releaseIncomingShareFiles).mockClear();
  mount(<ImportProbe botId="bot-share-reuse" uploadConfig={twoAttachments} />);
  vi.mocked(readDroppedFiles).mockResolvedValueOnce({ attachments: [picked("d1")], skipped: [] });
  // A dropped file takes the last slot while the share is read.
  await act(async () => fileDrop.onDrop?.({ files: [], skipped: [] }));
  await act(async () => settle());

  expect(attachments.activePendingAttachments.map((item) => item.id)).toEqual(["e1", "d1"]);
  expect(releaseIncomingShareFiles).not.toHaveBeenCalledWith(
    expect.arrayContaining([expect.objectContaining({ uri: files[0]!.uri })]),
  );
});

it("keeps a share whose read settles between a warm link's commit and its effects", async () => {
  const files = [{ uri: "file:///group/w1.txt", name: "w1.txt", mimeType: "text/plain" }];
  const share = { text: "", files, arrivedAt: Date.now(), generation: 1 };
  vi.mocked(takeIncomingShare).mockReturnValueOnce(share);
  let settle!: () => void;
  vi.mocked(readSharedFiles).mockReturnValueOnce(
    new Promise((resolve) => {
      settle = () =>
        resolve({
          attachments: [
            { id: "w1", name: "w1.txt", mimeType: "text/plain", uri: "file:///w1.txt" },
          ],
          skipped: [],
          failedFiles: [],
          sources: [files[0]!.uri],
        });
    }),
  );
  /** Settles the read in the warm link's layout phase, after its commit and before its effects. */
  function SettleOnCommit({ botId }: { botId: string }) {
    useLayoutEffect(() => {
      if (botId === "bot-warm-b") settle();
    }, [botId]);
    return null;
  }
  vi.mocked(retryIncomingShare).mockClear();
  vi.mocked(releaseIncomingShareFiles).mockClear();
  mount(<ImportProbe botId="bot-warm-a" />);

  // Outside act, so React schedules the passive effects as it does on a device.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  root.render(
    <>
      <ImportProbe botId="bot-warm-b" />
      <SettleOnCommit botId="bot-warm-b" />
    </>,
  );
  // Wait for the requeue itself: the passive effects run on the scheduler's clock, not a fixed delay.
  await vi.waitFor(() => expect(retryIncomingShare).toHaveBeenCalledWith(share));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  // The share goes back to the queue, as when the read settles after the switch; it is not dropped.
  expect(retryIncomingShare).toHaveBeenCalledWith(share);
  expect(releaseIncomingShareFiles).not.toHaveBeenCalledWith(
    expect.arrayContaining([expect.objectContaining({ uri: files[0]!.uri })]),
  );
});

it("keeps a share for the committed chat when a render of another chat is discarded", async () => {
  const files = [{ uri: "file:///group/t1.txt", name: "t1.txt", mimeType: "text/plain" }];
  const share = { text: "", files, arrivedAt: Date.now(), generation: 1 };
  vi.mocked(takeIncomingShare).mockReturnValueOnce(share);
  let settle!: () => void;
  vi.mocked(readSharedFiles).mockReturnValueOnce(
    new Promise((resolve) => {
      settle = () =>
        resolve({
          attachments: [
            { id: "t1", name: "t1.txt", mimeType: "text/plain", uri: "file:///t1.txt" },
          ],
          skipped: [],
          failedFiles: [],
          sources: [files[0]!.uri],
        });
    }),
  );
  const never = new Promise<never>(() => {});
  function Suspends(): null {
    use(never);
    return null;
  }
  vi.mocked(retryIncomingShare).mockClear();
  mount(
    <Suspense fallback={null}>
      <ImportProbe botId="bot-kept-a" />
    </Suspense>,
  );

  // A transition renders chat B, which suspends, so chat A stays on screen.
  await act(async () =>
    startTransition(() =>
      root.render(
        <Suspense fallback={null}>
          <ImportProbe botId="bot-kept-b" />
          <Suspends />
        </Suspense>,
      ),
    ),
  );
  await act(async () => settle());
  // The suspended render of chat B is discarded: chat A renders again.
  await act(async () =>
    root.render(
      <Suspense fallback={null}>
        <ImportProbe botId="bot-kept-a" />
      </Suspense>,
    ),
  );

  expect(retryIncomingShare).not.toHaveBeenCalledWith(share);
  const kept = committedAttachments.activePendingAttachments;
  expect(kept.map((item) => item.id)).toEqual(["t1"]);
});
