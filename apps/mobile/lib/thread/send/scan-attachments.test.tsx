// @vitest-environment jsdom

import { resolveComposerSendPlan } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThreadAttachments } from "./thread-attachments";
import * as sends from "./thread-feedback";

const phone = vi.hoisted(() => ({
  scanner: { isReady: vi.fn(), install: vi.fn(), prepare: vi.fn(), open: vi.fn() },
  /** The app's own files and their sizes. */
  files: new Map<string, number>(),
  /** Leaves the app, or comes back to it. */
  toggleApp: () => {},
  online: false,
  /** What the queue cannot write, like on a full phone. */
  refuses: "" as "" | "copy" | "index",
  upload: vi.fn(),
  signOut: () => {},
}));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "RakazoDocumentScan" ? phone.scanner : null,
}));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private uri: string) {}
    info() {
      return { exists: phone.files.has(this.uri), size: phone.files.get(this.uri) };
    }
    delete() {
      if (!phone.files.delete(this.uri)) throw new Error("No such file");
    }
  },
}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-image-picker", () => ({}));
vi.mock("../../platform/app-foreground", () => ({
  subscribeAppState: () => () => {},
  subscribeAppVisible: (toggleApp: () => void) => Object.assign(phone, { toggleApp }) && (() => {}),
}));
vi.mock("../../platform/monitoring", () => ({}));
vi.mock("../../api/session", () => ({
  registerSessionDiskCache: (clear: () => void) => Object.assign(phone, { signOut: clear }),
}));
vi.mock("../../composer/use-file-drop", () => ({ useFileDrop: () => {} }));
vi.mock("../../composer/composer-draft", () => ({
  readComposerDraft: () => ({ text: "" }),
  saveUnsavedDraft: () => undefined,
}));
vi.mock("../../composer/incoming-share", () => ({}));

const account = { apiBase: "https://example.test", userId: "user-1" };
const scopes = { a: { ...account, threadKey: "a" }, b: { ...account, threadKey: "b" } };
const session = { ...account, spaceId: null, cacheSession: "session" };
const MB = 1024 * 1024;
const limits = { maxUploadSizeBytes: MB, maxAttachmentsPerMessage: 1 };
let chat: {
  attachments: ReturnType<typeof useThreadAttachments>;
  feedback: ReturnType<typeof sends.useThreadFeedback>;
};
let nonce = 0;
let roots: Root[] = [];

function Screen({ id, focused = true }: { id: "a" | "b"; focused?: boolean }) {
  const chatInputs = { botId: id, readOnly: false, focused, draftScope: scopes[id] };
  const attachments = useThreadAttachments({ ...chatInputs, uploadConfig: limits });
  const feedback = sends.useThreadFeedback(id, () => `nonce-${++nonce}`);
  if (focused) chat = { attachments, feedback };
  return null;
}
function open(id: "a" | "b") {
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  act(() => root.render(<Screen id={id} />));
  return root;
}
const settle = () => act(flush);
const tapScan = () => act(async () => chat.attachments.attachFrom("scan"));
const attached = () => chat.attachments.activePendingAttachments.map(({ uri }) => uri);
const files = () => [...phone.files.keys()];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date(2026, 11, 3, 9, 5, 7), toFake: ["Date"] });
  vi.resetAllMocks();
  Object.assign(phone, { online: false, refuses: "" });
  phone.files.clear();
  phone.scanner.isReady.mockResolvedValue(true);
  phone.scanner.install.mockResolvedValue(undefined);
  phone.scanner.prepare.mockResolvedValue(undefined);
  phone.scanner.open.mockImplementation(async () => {
    phone.files.set("scan.pdf", MB);
    return "scan.pdf";
  });
  sends.configureUnsentSends({
    request: async () => ({ seq: 1 }),
    upload: phone.upload,
    scope: () => session,
    serverReachable: () => phone.online,
    passwordChanging: () => false,
    errorText: String,
    notDelivered: () => {},
    disk: {
      admit({ payload }) {
        if (phone.refuses === "copy") throw new Error("No space left on device");
        payload.attachments = payload.attachments.map((item) => ({ ...item, uri: "outbox/0" }));
        phone.files.set("outbox/0", MB);
        return true;
      },
      save() {
        if (phone.refuses === "index") throw new Error("No space left on device");
      },
      forget: () => void phone.files.delete("outbox/0"),
      load: () => [],
      clear: () => {},
    },
  });
  sends.restoreUnsentSends();
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
    sends.clearUnsentSends();
  });
  phone.signOut();
  roots = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("attaches every scanned page as one PDF named after the time", async () => {
  open("a");
  await tapScan();
  expect(phone.scanner.prepare).toHaveBeenCalledWith(20);
  expect(chat.attachments.activePendingAttachments).toEqual([
    expect.objectContaining({
      name: "Scan 2026-12-03 09.05.07.pdf",
      mimeType: "application/pdf",
      uri: "scan.pdf",
    }),
  ]);
  expect(files()).toEqual(["scan.pdf"]);

  // Said before the scanner opens, so nobody scans pages that have no room.
  await tapScan();
  expect(chat.attachments.attachmentNotice).toBe("Skipped Document scanner (max 1 attachments)");
  expect(phone.scanner.open).toHaveBeenCalledOnce();
});

it.each([
  ["is over the upload limit", MB + 1, "over 1 MiB"],
  ["cannot be read", 0, "could not read"],
])("reports and deletes a scan that %s", async (_, size, reason) => {
  phone.scanner.open.mockImplementation(async () => {
    if (size) phone.files.set("scan.pdf", size);
    return "scan.pdf";
  });
  open("a");
  await tapScan();
  const notice = `Skipped Scan 2026-12-03 09.05.07.pdf (${reason})`;
  expect(chat.attachments.attachmentNotice).toBe(notice);
  expect([attached(), files()]).toEqual([[], []]);
});

it.each([
  ["isReady", "ERR_UNEXPECTED", "Document scanner (Not available here)"],
  ["install", "ERR_UNEXPECTED", "Could not download Document scanner. Try again."],
  ["prepare", "ERR_UNEXPECTED", "Document scanner (Not available here)"],
  ["open", "ERR_UNEXPECTED", "Document scanner (Not available here)"],
  ["open", "ERR_SCAN_LOST", "Could not attach files"],
] as const)("says what failed when %s rejects with %s", async (step, code, notice) => {
  if (step === "install") phone.scanner.isReady.mockResolvedValue(false);
  const native = new Error("Call to function 'RakazoDocumentScan' has been rejected.");
  phone.scanner[step].mockRejectedValue(Object.assign(native, { code }));
  open("a");
  await tapScan();
  expect(chat.attachments.attachmentNotice).toBe(notice);
});

describe.each([
  ["isReady", true],
  ["isReady", false],
  ["install", true],
  ["prepare", true],
] as const)("while %s is awaited, then answers %s", (wait, answer) => {
  async function waiting() {
    const answered = deferred<boolean>();
    if (wait === "install") phone.scanner.isReady.mockResolvedValue(false);
    phone.scanner[wait].mockReturnValue(answered.promise);
    const screen = open("a");
    await tapScan();
    return { screen, finish: () => act(async () => answered.resolve(answer)) };
  }

  it("opens one scanner over the chat that stayed, however often it is tapped", async () => {
    const { finish } = await waiting();
    await tapScan();
    const downloading = wait === "install" ? "Document scanner (Downloading…)" : null;
    expect(chat.attachments.attachmentNotice).toBe(downloading);
    const closed = deferred<null>();
    phone.scanner.open.mockReturnValueOnce(closed.promise);
    await finish();
    await tapScan();
    expect(phone.scanner.open).toHaveBeenCalledOnce();
    await act(async () => closed.resolve(null));
    expect([attached(), chat.attachments.attachmentNotice]).toEqual([[], null]);
    await tapScan();
    expect(attached()).toEqual(["scan.pdf"]);
  });

  const show = (id: "a" | "b", focused?: boolean) => (screen: Root) =>
    screen.render(<Screen id={id} focused={focused} />);
  it.each<[string, ...Array<(screen: Root) => void>]>([
    ["another chat on the same screen", show("b")],
    ["another chat on the same screen and back", show("b"), show("a")],
    ["the list", (screen) => screen.unmount()],
    ["the list and back", (screen) => screen.unmount(), () => void open("a")],
    ["a screen on top", show("a", false)],
    ["a screen on top and back", show("a", false), show("a")],
    ["another app and back", () => phone.toggleApp(), () => phone.toggleApp()],
  ])("does not open it after leaving for %s", async (_, ...steps) => {
    const { screen, finish } = await waiting();
    for (const step of steps) act(() => step(screen));
    await finish();
    expect(phone.scanner.open).not.toHaveBeenCalled();
    expect(phone.scanner.install).toHaveBeenCalledTimes(wait === "install" ? 1 : 0);
  });
});

it("keeps a failed download out of the chat opened meanwhile and of newer requests", async () => {
  const downloads = [1, 2, 3, 4].map(() => deferred<void>());
  const fail = (at: number) => act(async () => downloads[at]?.reject(new Error("offline")));
  phone.scanner.isReady.mockResolvedValue(false);
  for (const { promise } of downloads) phone.scanner.install.mockReturnValueOnce(promise);
  const screen = open("a");
  for (let taps = 0; taps < 3; taps++) {
    await tapScan();
    phone.toggleApp();
  }
  await fail(0);
  expect(chat.attachments.attachmentNotice).toBe("Document scanner (Downloading…)");
  await act(async () => downloads[2]?.resolve());
  await fail(1);
  expect(chat.attachments.attachmentNotice).toBeNull();
  await tapScan();
  act(() => screen.render(<Screen id="b" />));
  await fail(3);
  expect(chat.attachments.attachmentNotice).toBeNull();
});

const dropped = { id: "d", name: "d", mimeType: "text/plain", uri: "d", threadKey: "a" } as const;
it.each<[string, (screen: Root) => void]>([
  ["whose screen closed", (screen) => screen.unmount()],
  ["whose screen shows another chat", (screen) => screen.render(<Screen id="b" />)],
  ["whose room was taken", () => chat.attachments.setPendingAttachments([dropped])],
])("deletes a scan %s while the scanner was open", async (_, change) => {
  const scanned = deferred<string>();
  phone.scanner.open.mockReturnValueOnce(scanned.promise);
  const screen = open("a");
  await tapScan();
  act(() => change(screen));
  phone.files.set("scan.pdf", 1);
  await act(async () => scanned.resolve("scan.pdf"));
  expect(files()).toEqual([]);
});

it("keeps an unsent scan while its chat is away and deletes it once removed", async () => {
  const screen = open("a");
  await tapScan();
  act(() => screen.unmount());
  open("b");
  open("a");
  expect([attached(), files()]).toEqual([["scan.pdf"], ["scan.pdf"]]);
  act(() => chat.attachments.setPendingAttachments([]));
  expect(files()).toEqual([]);
});

it("keeps a scan when another chat's draft changes in the same moment", async () => {
  open("b");
  const other = chat;
  const scanned = deferred<string>();
  phone.scanner.open.mockReturnValueOnce(scanned.promise);
  open("a");
  await tapScan();
  phone.files.set("scan.pdf", 1);
  await act(async () => {
    other.attachments.setPendingAttachments([]);
    scanned.resolve("scan.pdf");
    await flush();
  });
  expect([attached(), files()]).toEqual([["scan.pdf"], ["scan.pdf"]]);
});

describe("a sent scan", () => {
  /** Queues the draft and empties the composer, as sending a message does. */
  async function send() {
    open("a");
    await tapScan();
    act(() => {
      const attempt = chat.feedback.sendAttempt({
        originThreadKey: "a",
        displayText: "",
        replyPreview: null,
        botTarget: "a",
        reroutedToGroup: false,
        plan: resolveComposerSendPlan({ text: "", mentions: [], hasAttachments: true }),
        attachments: chat.attachments.activePendingAttachments,
      });
      chat.attachments.setPendingAttachments([]);
      void chat.feedback.send(attempt);
    });
    await settle();
  }

  it("is deleted once the queue has its own copy", async () => {
    await send();
    expect(files()).toEqual(["outbox/0"]);
  });

  it.each(["copy", "index"] as const)("stays while the queue cannot save its %s", async (step) => {
    phone.refuses = step;
    await send();
    expect(files()).toContain("scan.pdf");

    const uploaded = deferred<{ id: string }>();
    phone.upload.mockReturnValue(uploaded.promise);
    phone.online = true;
    void sends.sendWaitingMessages();
    await settle();
    expect(phone.upload.mock.lastCall?.[1]).toMatchObject({ uri: "scan.pdf" });
    // The queue has its copy at last, but this upload still reads the original.
    phone.refuses = "";
    act(() => sends.saveUnsentSends());
    expect(files().sort()).toEqual(["outbox/0", "scan.pdf"]);
    uploaded.resolve({ id: "artifact" });
    await settle();
    expect(files()).not.toContain("scan.pdf");
  });
});
