// @vitest-environment jsdom

import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { files } from "../../composer/composer-disk.test-support";
import type { IncomingShare } from "../../composer/incoming-share";
import { finishIncomingShare, releaseIncomingShareFiles } from "../../composer/incoming-share";
import { readSharedFiles } from "../../composer/pick-attachments";
import type { useShareSend } from "./share-send";
import { prepareUnsentSends } from "./unsent-sends";

const inbox = vi.hoisted(() => ({ pending: null as object | null, chosen: "", replaced: false }));
vi.mock("../../composer/incoming-share", () => ({
  chooseIncomingShareThread: (threadKey: string) => {
    inbox.chosen = threadKey;
  },
  takeIncomingShare: (threadKey: string) => {
    const share = inbox.chosen === threadKey ? inbox.pending : null;
    inbox.pending = null;
    return share;
  },
  hasIncomingShare: () => inbox.pending !== null,
  incomingShareReplaced: () => inbox.replaced,
  retryIncomingShare: (share: object) => {
    inbox.pending ??= share;
  },
  releaseIncomingShareFiles: vi.fn(),
  finishIncomingShare: vi.fn(),
}));
vi.mock("../../composer/pick-attachments", () => ({ readSharedFiles: vi.fn() }));
vi.mock("../../i18n/i18n", () => ({ dateLocaleForUi: () => "en" }));
vi.mock("./thread-attachments", () => ({
  formatAttachmentSkip: (file: { name: string; reason: string }) => `${file.name} (${file.reason})`,
}));
vi.mock("./unsent-sends", () => ({ prepareUnsentSends: vi.fn() }));

const bot = { id: "bot-b", name: "Chief", spaceId: "space-b", threadId: "thread-b" };
const link = "https://example.com/article";
const share = (text: string, names: string[] = []): IncomingShare => ({
  text,
  files: names.map((name) => ({ uri: `content://media/${name}`, name, mimeType: null })),
  arrivedAt: 0,
  generation: 1,
});
const request = vi.fn();
const upload = vi.fn();
const onSent = vi.fn();
const onFailed = vi.fn();
const read = (attachments: object[], skipped: object[] = []) =>
  vi.mocked(readSharedFiles).mockResolvedValueOnce({ attachments, skipped } as never);

/** Set to make the disk refuse the queue. */
let save: undefined | (() => void);
/** The app from its start: the saved queue is all that an earlier run leaves. */
async function launch() {
  vi.resetModules();
  const sends = await import("./thread-feedback");
  const { outboxDisk } = await import("./outbox-disk");
  sends.configureUnsentSends({
    request,
    upload,
    scope: () => scope,
    serverReachable: () => true,
    passwordChanging: () => false,
    errorText: String,
    notDelivered: vi.fn(),
    disk: { ...outboxDisk, save: (attempts) => (save ?? outboxDisk.save)(attempts) },
  });
  sends.restoreUnsentSends();
  return sends;
}
const scope = {
  apiBase: "https://api.example.test",
  userId: "user-a",
  cacheSession: "session-a",
  spaceId: "space-a",
};
let root: Root;
let screen: ReturnType<typeof useShareSend>;
let sends: Awaited<ReturnType<typeof launch>>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  files.clear();
  save = undefined;
  inbox.replaced = false;
  request.mockResolvedValue({ seq: 1, runId: "run", taskId: "task" });
  upload.mockResolvedValue({ id: "artifact" });
  sends = await launch();
  const { useShareSend: useSend } = await import("./share-send");
  function Screen() {
    screen = useSend({ limits: { maxAttachmentsPerMessage: 2 }, onSent, onFailed });
    return null;
  }
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Screen />));
});
afterEach(() => {
  act(() => root.unmount());
  sends.clearUnsentSends();
});

const press = (note = "") => act(() => screen.send(bot, note));

it("sends a double press once, to the bot's own Space, with the shared words marked", async () => {
  inbox.pending = share(link);
  read([]);
  await act(() => Promise.all([screen.send(bot, " Read "), screen.send(bot, "")]));
  await act(flush);
  expect(request.mock.calls).toEqual([
    [
      "threads/send",
      // A bot whose chat became shared meanwhile refuses it.
      expect.objectContaining({
        botId: "bot-b",
        expectedThreadId: "thread-b",
        text: `Read\n\n${link}`,
        sharedFrom: 6,
      }),
      undefined,
      "space-b",
    ],
  ]);
  expect(onSent).toHaveBeenCalledExactlyOnceWith(bot);
  expect(onFailed).not.toHaveBeenCalled();
  // The share stays on screen, busy, until the chat replaces it.
  expect(screen.sending?.text).toBe(link);
});

it("sends files without a note, in one message", async () => {
  const shared = share("", ["a.png", "b.pdf"]);
  inbox.pending = shared;
  const picked = shared.files.map(({ name }) => ({ id: name, name, uri: `cache/${name}` }));
  read(picked);
  await press();
  await act(flush);
  expect(readSharedFiles).toHaveBeenCalledWith(shared.files, 0, expect.any(Number), 2);
  expect(upload.mock.calls.map(([, file, , space]) => [file.name, space])).toEqual([
    ["a.png", "space-b"],
    ["b.pdf", "space-b"],
  ]);
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]![1]).toMatchObject({ artifactIds: ["artifact", "artifact"] });
  expect(request.mock.calls[0]![1].text).toBeUndefined();
  expect(releaseIncomingShareFiles).toHaveBeenCalledWith(shared.files);
});

it("sends the same message again when the app ended before the server answered", async () => {
  const shared = share(link);
  inbox.pending = shared;
  read([]);
  request.mockReturnValueOnce(new Promise(() => {}));
  await press("Read");
  expect(onSent).toHaveBeenCalledOnce();
  // The saved message holds it now, so Android no longer needs to open with it.
  expect(finishIncomingShare).toHaveBeenCalledExactlyOnceWith(shared);
  const first = request.mock.calls[0]!;

  const next = await launch();
  await next.sendWaitingMessages();
  expect(request.mock.calls).toEqual([first, first]);
  expect(first[1].clientNonce).toMatch(/\S/);
  // Accepted now, so a third start has nothing to send.
  await (await launch()).sendWaitingMessages();
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  [
    "a file cannot be read",
    "",
    [{ name: "b.png", reason: "could not read" }],
    "b.png (could not read)",
  ],
  [
    "the text is too long",
    "x".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH + 1),
    [],
    "Messages can be up to 100,000 characters.",
  ],
])("sends nothing and says why when %s", async (_, text, skipped, reason) => {
  const shared = share(text, ["a.png", "b.png"]);
  inbox.pending = shared;
  read([{ id: "a", name: "a.png", uri: "cache/a.png" }], skipped);
  await press("Read");
  expect(onFailed).toHaveBeenCalledExactlyOnceWith(reason);
  expect(request).not.toHaveBeenCalled();
  expect(sends.hasUnsentSends()).toBe(false);
  expect(onSent).not.toHaveBeenCalled();
  // Back on the screen with its files, for another try or another bot.
  expect(inbox.pending).toBe(shared);
  expect(screen.sending).toBeNull();
  expect(releaseIncomingShareFiles).not.toHaveBeenCalled();
  expect(finishIncomingShare).not.toHaveBeenCalled();
});

it("leaves the share with Android until a message the disk refused is delivered", async () => {
  const shared = share(link);
  inbox.pending = shared;
  read([]);
  const answer = deferred<object>();
  request.mockReturnValueOnce(answer.promise);
  save = () => {
    throw new Error("No space left");
  };
  await press();
  await act(flush);
  expect(request).toHaveBeenCalledOnce();
  request.mockRejectedValue(new TypeError("Network request failed"));
  inbox.pending = share("Another");
  read([]);
  await press();
  await act(flush);
  expect(finishIncomingShare).not.toHaveBeenCalled();
  answer.resolve({ seq: 1, runId: "run", taskId: "task" });
  await act(flush);
  // Only the delivered one: the other failed offline, and goes out by itself later.
  expect(finishIncomingShare).toHaveBeenCalledExactlyOnceWith(shared);
  request.mockResolvedValue({ seq: 2, runId: "run", taskId: "task" });
  await act(() => sends.sendWaitingMessages(true));
  expect(finishIncomingShare).toHaveBeenCalledTimes(2);
});

it("lets Android forget the share once the disk takes the message after all, still unsent", async () => {
  const shared = share(link);
  inbox.pending = shared;
  read([]);
  request.mockRejectedValue(new TypeError("Network request failed"));
  save = () => {
    throw new Error("No space left");
  };
  await press();
  await act(flush);
  await act(() => sends.sendWaitingMessages(true));
  expect(finishIncomingShare).not.toHaveBeenCalled();
  save = undefined;
  await act(() => sends.sendWaitingMessages(true));
  expect(finishIncomingShare).toHaveBeenCalledExactlyOnceWith(shared);
  // The next start sends the saved message, and only that one.
  const next = await launch();
  request.mockReset().mockResolvedValue({ seq: 1, runId: "run", taskId: "task" });
  await next.sendWaitingMessages();
  expect(request).toHaveBeenCalledOnce();
  expect(finishIncomingShare).toHaveBeenCalledOnce();
});

it("says why when the outbox is not ready", async () => {
  inbox.pending = share(link);
  vi.mocked(prepareUnsentSends).mockRejectedValueOnce(new Error("Sign in again"));
  await press();
  expect(onFailed).toHaveBeenCalledExactlyOnceWith("Sign in again");
  expect(inbox.pending).not.toBeNull();
});

it("drops a share that was closed while its files were read", async () => {
  inbox.pending = share("", ["a.png"]);
  const files = deferred<never>();
  vi.mocked(readSharedFiles).mockReturnValueOnce(files.promise);
  let sending: Promise<void>;
  act(() => {
    sending = screen.send(bot, "");
  });
  expect(screen.sending).not.toBeNull();
  screen.stop();
  files.resolve({ attachments: [], skipped: [] } as never);
  await act(() => sending);
  expect(request).not.toHaveBeenCalled();
  expect(onSent).not.toHaveBeenCalled();
  expect(onFailed).not.toHaveBeenCalled();
});

it("shows a newer share once the one being read is closed, and lets it be sent", async () => {
  inbox.pending = share("", ["a.png"]);
  const reads = [deferred<never>(), deferred<never>()];
  for (const { promise } of reads) vi.mocked(readSharedFiles).mockReturnValueOnce(promise);
  const sending: Promise<void>[] = [];
  const start = () => act(() => void sending.push(screen.send(bot, "")));
  start();
  inbox.pending = share("newer");
  act(() => screen.stop());
  expect(screen.sending).toBeNull();
  start();
  // The closed one ends, even with an error, without touching the newer one.
  reads[0]!.reject(new Error("Gone"));
  await act(() => sending[0]);
  expect(screen.sending).toMatchObject({ text: "newer" });
  expect(onFailed).not.toHaveBeenCalled();
  reads[1]!.resolve({ attachments: [], skipped: [] } as never);
  await act(() => sending[1]);
  await act(flush);
  expect(request.mock.calls.map(([, input]) => input.text)).toEqual(["newer"]);
});

it("does not send files that a newer share may have replaced", async () => {
  inbox.pending = share("", ["report.pdf"]);
  inbox.replaced = true;
  read([{ id: "a", name: "report.pdf", uri: "cache/a" }]);
  await press("Mine");
  expect(onFailed).toHaveBeenCalledExactlyOnceWith("report.pdf (could not read)");
  expect(request).not.toHaveBeenCalled();
  expect(sends.hasUnsentSends()).toBe(false);
});

it("stays for a newer share that arrived while this one was sent", async () => {
  inbox.pending = share(link);
  vi.mocked(readSharedFiles).mockImplementationOnce(async () => {
    inbox.pending = share("newer");
    return { attachments: [], skipped: [], failedFiles: [], sources: [] };
  });
  await press();
  expect(request).toHaveBeenCalledOnce();
  expect(onSent).not.toHaveBeenCalled();
  expect(screen.sending).toBeNull();
  expect(inbox.pending).toMatchObject({ text: "newer" });
});
