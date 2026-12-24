// @vitest-environment jsdom

import type { Bot, Routine } from "@rakazo/contracts";
import { ROUTINE_TRIGGER_REQUIRED } from "@rakazo/contracts";
import type { Deferred } from "@rakazo/core/test-async";
import { deferred } from "@rakazo/core/test-async";
import { toast } from "@rakazo/ui-web";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { createSpaceRpc } from "../../lib/query/rpc";
import { emptyWatchDraft } from "../../lib/routines/routine-draft";
import { useRoutineEditor } from "./use-routine-editor";

const routine: Routine = {
  id: "routine-1",
  botId: "bot-1",
  name: "Daily",
  prompt: "",
  crons: ["0 9 * * *"],
  timezone: "UTC",
  active: true,
  notify: true,
  inChat: false,
  webhookEnabled: false,
  githubEnabled: false,
  messageProvider: null,
  emailSenders: null,
  eventFilters: {},
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  watch: null,
  watchState: null,
  lastRunAt: null,
  nextRunAt: null,
  endsAt: null,
  createdAt: "2026-10-01T00:00:00.000Z",
};

let root: Root;
let editor: ReturnType<typeof useRoutineEditor>;
let finishUpdate: Deferred<Routine>;
const update = vi.fn();
const list = vi.fn();
const me = vi.fn();
const create = vi.fn();
const ensureWebhookSecret = vi.fn();
const rotateWebhookSecret = vi.fn();
const testRun = vi.fn();
const openGroup = vi.fn();
const refreshThread = vi.fn(async () => ({}) as never);
let activeBot: Bot;
const activeBotId = { current: "" };

function Harness() {
  editor = useRoutineEditor({
    rpc: {
      me,
      routines: { update, create, list, testRun },
      bots: { ensureWebhookSecret, rotateWebhookSecret },
    } as unknown as ReturnType<typeof createSpaceRpc>,
    active: activeBot,
    activeBotId,
    timezone: "UTC",
    chatConnections: [],
    messagingProviders: [],
    setBots: () => {},
    refreshThread,
    openGroup,
    setPanel: () => {},
  });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeBot = { id: "bot-1", webhookConfigured: false } as Bot;
  activeBotId.current = activeBot.id;
  update.mockImplementation(() => {
    finishUpdate = deferred();
    return finishUpdate.promise;
  });
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps edits made while a save is in flight", async () => {
  act(() => editor.editRoutine(routine));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, name: "Weekly" }));

  let saving!: Promise<void>;
  act(() => {
    saving = editor.editorProps!.onSave() as unknown as Promise<void>;
  });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ name: "Weekly" }));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, name: "Monthly" }));

  await act(async () => {
    finishUpdate.resolve({ ...routine, name: "Weekly", prompt: "Check in." });
    await saving;
  });

  expect(editor.editingRoutine?.name).toBe("Weekly");
  expect(editor.editorProps!.draft.name).toBe("Monthly");
  expect(editor.editorProps!.draft.prompt).toBe("Check in.");
});

it("saves a copy in the zone of the routine it copies", async () => {
  const newYork = { ...routine, timezone: "America/New_York" };
  create.mockResolvedValue({ ...newYork, id: "routine-2", active: false });
  act(() => editor.editRoutine(newYork));
  act(() => editor.editorProps!.onCopy());
  expect(editor.editorProps!.timezone).toBe("America/New_York");
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ timezone: "America/New_York", active: false }),
  );
});

it("sends on/off only when the save changes it", async () => {
  update.mockResolvedValue(routine);
  act(() => editor.editRoutine(routine));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, name: "Renamed" }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[0]![0]).not.toHaveProperty("active");

  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, active: false }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[1]![0]).toMatchObject({ active: false });
});

it("sends Use my computer only when the owner flips it", async () => {
  const own = { ...routine, prompt: "Check the backups", useComputer: false };
  update.mockResolvedValue(own);
  act(() => editor.editRoutine(own));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, name: "Renamed" }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[0]![0]).not.toHaveProperty("useComputer");

  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, useComputer: true }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[1]![0]).toMatchObject({ useComputer: true });
});

it("approves again the prompt shown when a save edits it while Use my computer is on", async () => {
  const own = { ...routine, prompt: "Check the backups", useComputer: true };
  update.mockResolvedValue(own);
  act(() => editor.editRoutine(own));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, active: !own.active }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[0]![0]).not.toHaveProperty("useComputer");

  act(() => editor.editRoutine(own));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, prompt: "Twice" }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[1]![0]).toMatchObject({ useComputer: true, prompt: "Twice" });
});

it("never sends Use my computer for a routine that doesn't offer it", async () => {
  update.mockResolvedValue(routine);
  act(() => editor.editRoutine(routine));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, useComputer: true }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[0]![0]).not.toHaveProperty("useComputer");
});

it("shows a revealed webhook secret only for the bot it belongs to", async () => {
  let finishEnsure!: Deferred<{ secret: string }>;
  ensureWebhookSecret.mockImplementation(() => {
    finishEnsure = deferred();
    return finishEnsure.promise;
  });
  let ensuring!: Promise<void>;
  act(() => {
    ensuring = editor.editorProps!.onEnsureWebhook() as Promise<void>;
  });

  activeBot = { id: "bot-2", webhookConfigured: false } as Bot;
  act(() => root.render(<Harness />));
  await act(async () => {
    finishEnsure.resolve({ secret: "secret-1" });
    await ensuring;
  });
  expect(editor.editorProps!.webhook.secret).toBeNull();
  expect(editor.editorProps!.webhook.configured).toBe(false);

  activeBot = { id: "bot-1", webhookConfigured: true } as Bot;
  act(() => root.render(<Harness />));
  expect(editor.editorProps!.webhook.secret).toBe("secret-1");
});

it("keeps each bot's revealed secret when key requests overlap", async () => {
  const finishFirst = deferred<{ secret: string }>();
  const finishSecond = deferred<{ secret: string }>();
  ensureWebhookSecret
    .mockReturnValueOnce(finishFirst.promise)
    .mockReturnValueOnce(finishSecond.promise);
  let first!: Promise<void>;
  act(() => {
    first = editor.editorProps!.onEnsureWebhook() as Promise<void>;
  });
  activeBot = { id: "bot-2", webhookConfigured: false } as Bot;
  act(() => root.render(<Harness />));
  let second!: Promise<void>;
  act(() => {
    second = editor.editorProps!.onEnsureWebhook() as Promise<void>;
  });
  await act(async () => {
    finishFirst.resolve({ secret: "secret-1" });
    finishSecond.resolve({ secret: "secret-2" });
    await Promise.all([first, second]);
  });
  expect(editor.editorProps!.webhook.secret).toBe("secret-2");

  activeBot = { id: "bot-1", webhookConfigured: true } as Bot;
  act(() => root.render(<Harness />));
  expect(editor.editorProps!.webhook.secret).toBe("secret-1");
});

it("shows no key when the bot already had one", async () => {
  ensureWebhookSecret.mockResolvedValue({ path: "/hooks/bot-1", webhookConfigured: true });
  await act(async () => {
    await editor.editorProps!.onEnsureWebhook();
  });
  expect(editor.editorProps!.webhook.secret).toBeNull();
  expect(editor.editorProps!.error).toBeNull();
});

it("replaces the key when asked to rotate it", async () => {
  rotateWebhookSecret.mockResolvedValue({ secret: "secret-new" });
  await act(async () => {
    await editor.editorProps!.onRotateWebhook();
  });
  expect(ensureWebhookSecret).not.toHaveBeenCalled();
  expect(editor.editorProps!.webhook.secret).toBe("secret-new");
});

it("never shows a made key once a later rotation has landed", async () => {
  const made = deferred<{ secret: string }>();
  ensureWebhookSecret.mockReturnValue(made.promise);
  rotateWebhookSecret.mockResolvedValue({ secret: "secret-rotated" });
  let ensuring!: Promise<void>;
  act(() => {
    ensuring = editor.editorProps!.onEnsureWebhook() as Promise<void>;
  });
  await act(async () => {
    await editor.editorProps!.onRotateWebhook();
  });
  await act(async () => {
    made.resolve({ secret: "secret-revoked" });
    await ensuring;
  });
  expect(editor.editorProps!.webhook.secret).toBe("secret-rotated");
});

it("shows why a key cannot be set instead of leaving the rejection unhandled", async () => {
  ensureWebhookSecret.mockRejectedValue(
    Object.assign(new Error("Forbidden"), { code: "FORBIDDEN", status: 403 }),
  );
  await act(async () => {
    await editor.editorProps!.onEnsureWebhook();
  });
  expect(editor.editorProps!.error).toBe("Only the bot's creator can set its webhook key.");
});

it("drops a key failure that arrives after switching to another bot", async () => {
  let fail!: Deferred<{ secret: string }>;
  ensureWebhookSecret.mockImplementation(() => {
    fail = deferred();
    return fail.promise;
  });
  let ensuring!: Promise<void>;
  act(() => {
    ensuring = editor.editorProps!.onEnsureWebhook() as Promise<void>;
  });
  activeBotId.current = "bot-2";
  await act(async () => {
    fail.reject(Object.assign(new Error("Forbidden"), { code: "FORBIDDEN" }));
    await ensuring;
  });
  expect(editor.editorProps!.error).toBeNull();
});

it("shares a pending Run now request between the list and the editor", async () => {
  const started = deferred<{ groupId: string }>();
  testRun.mockReturnValueOnce(started.promise);
  act(() => editor.editRoutine({ ...routine, id: "other" }));
  act(() => {
    void editor.runFromList!(routine);
    void editor.editorProps!.onTestRun();
  });
  expect(testRun).toHaveBeenCalledExactlyOnceWith({ routineId: routine.id });
  expect(editor.runFromList).toBeUndefined();
  await act(async () => started.resolve({ groupId: "group-1" }));
  expect(openGroup).toHaveBeenCalledWith("group-1");
  expect(editor.runFromList).toBeDefined();
});

it("reports a failed list run even after switching chats and allows a retry", async () => {
  const notify = vi.spyOn(toast, "error");
  try {
    testRun.mockRejectedValueOnce(new Error("Routine unavailable"));
    await act(async () => {
      const pending = editor.runFromList!(routine);
      activeBotId.current = "bot-2";
      await pending;
    });
    expect(notify).toHaveBeenCalledOnce();
    expect(editor.editingRoutine).toBeNull();
    expect(editor.runFromList).toBeDefined();
  } finally {
    notify.mockRestore();
  }
});

it("opens the group a group routine's Run now went to", async () => {
  testRun.mockResolvedValue({ runId: "run-1", groupId: "group-1" });
  act(() => editor.editRoutine(routine));
  await act(async () => {
    await editor.editorProps!.onTestRun();
  });
  expect(testRun).toHaveBeenCalledWith({ routineId: "routine-1" });
  expect(openGroup).toHaveBeenCalledWith("group-1");
  expect(refreshThread).not.toHaveBeenCalled();
});

it("stays put when they moved to another chat before the run was accepted", async () => {
  testRun.mockResolvedValue({ runId: "run-1", groupId: "group-1" });
  act(() => editor.editRoutine(routine));
  activeBotId.current = "bot-2";
  await act(async () => {
    await editor.editorProps!.onTestRun();
  });
  expect(openGroup).not.toHaveBeenCalled();
});

it("refreshes the bot's chat when Run now ran there", async () => {
  testRun.mockResolvedValue({ runId: "run-1", groupId: null });
  act(() => editor.editRoutine(routine));
  await act(async () => {
    await editor.editorProps!.onTestRun();
  });
  expect(refreshThread).toHaveBeenCalledWith("bot-1");
  expect(openGroup).not.toHaveBeenCalled();
});

it("sends the words that limit events only when they were edited", async () => {
  // Set in chat, where a phrase may hold the comma this field splits on.
  const chat = {
    ...routine,
    crons: [],
    messageProvider: "slack",
    eventFilters: { chat: { contains: ["Hello, world"] } },
  };
  update.mockResolvedValue(chat);
  act(() => editor.editRoutine(chat));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, name: "Renamed" }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[0]![0]).not.toHaveProperty("eventFilters");

  act(() =>
    editor.editorProps!.onChange({
      ...editor.editorProps!.draft,
      eventContains: { chat: "invoice, receipt" },
    }),
  );
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(update.mock.calls[1]![0]).toMatchObject({
    eventFilters: { chat: { contains: ["invoice", "receipt"] } },
  });
});

it("saves none of the typed words for a trigger the routine no longer has", async () => {
  create.mockResolvedValue({ ...routine, id: "routine-2", active: false });
  act(() => editor.editRoutine(routine));
  act(() => editor.editorProps!.onCopy());
  // Left behind by a trigger since removed; the field is hidden, so it can't be corrected.
  act(() =>
    editor.editorProps!.onChange({
      ...editor.editorProps!.draft,
      eventContains: { webhook: "x".repeat(201) },
    }),
  );
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ eventFilters: {} }));
});

it("keeps whole the words set in chat when another field is saved or the routine copied", async () => {
  const contains = ["Hello, world", ...Array.from({ length: 9 }, (_, index) => `word ${index}`)];
  const eventFilters = { chat: { contains } };
  const chat = { ...routine, crons: [], messageProvider: "slack", eventFilters };
  update.mockResolvedValue(chat);
  create.mockResolvedValue({ ...chat, id: "routine-2", active: false });
  act(() => editor.editRoutine(chat));
  act(() => editor.editorProps!.onChange({ ...editor.editorProps!.draft, name: "Renamed" }));
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(editor.editorProps!.error).toBeNull();
  expect(update).toHaveBeenCalledTimes(1);

  act(() => editor.editorProps!.onCopy());
  await act(async () => {
    await editor.editorProps!.onSave();
  });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ eventFilters }));
});

const krw = (amount: number) => ({ amount, currency: "krw" as const });
const url = "https://shop.example.test/cup";
const restock = { kind: "restock" as const, url, everyMinutes: 15, loud: false };
const holding = (watch: object) => ({ ...routine, crons: [], watch: { ...restock, ...watch } });
const watched = holding({ maxPrice: krw(50_000) });
const CHANGED = "This routine changed. Close this and check it.";
const OFFLINE = "Could not reach the server";

/** Edits the watch that is open and presses Save, all at once when `presses` is more than one. */
async function saveWatch(edit: object, presses = 1) {
  const { draft, onChange } = editor.editorProps!;
  act(() => onChange({ ...draft, watch: { ...emptyWatchDraft(), ...draft.watch, ...edit } }));
  const { onSave } = editor.editorProps!;
  await act(async () => void (await Promise.all(Array.from({ length: presses }, () => onSave()))));
}

/** Opens `saved` and saves an edit of its watch, while the server holds `now`. */
async function savePrice(edit: object, saved = watched, now?: Routine | null, presses?: number) {
  me.mockResolvedValue({ priceWatchEnabled: true });
  list.mockResolvedValue(now === null ? [] : [now ?? saved]);
  update.mockImplementation(async (input) => ({ ...saved, watch: input.watch ?? now?.watch }));
  act(() => editor.editRoutine(saved));
  await saveWatch(edit, presses);
}

it.each([
  ["changes", { price: "45,000" }, watched, krw(45_000)],
  ["removes", { price: "" }, watched, null],
  ["adds", { price: "9.5", priceCurrency: "usd" }, holding({}), { ...krw(950), currency: "usd" }],
])("%s a price and keeps what another screen changed besides", async (_, edit, saved, maxPrice) => {
  const now = { ...saved, watch: { ...saved.watch!, everyMinutes: 60 } };
  await savePrice(edit, saved, now);
  expect(update.mock.calls[0]![0].watch).toEqual({ ...now.watch, maxPrice });
  expect(editor.editorProps!.error).toBeNull();
});

it("says so when a renamed routine lost its watch elsewhere", async () => {
  update.mockRejectedValue(new Error(ROUTINE_TRIGGER_REQUIRED));
  act(() => editor.editRoutine(watched));
  const { draft, onChange } = editor.editorProps!;
  act(() => onChange({ ...draft, name: "Cups" }));
  await act(async () => void (await editor.editorProps!.onSave()));
  expect(update.mock.calls[0]![0]).not.toHaveProperty("watch");
  expect(editor.editorProps!.error).toBe(CHANGED);
});

it.each([
  ["no price", holding({})],
  ["a price over what the field takes", holding({ maxPrice: krw(150_000_000) })],
])("leaves a watch opened with %s as the server has it when it is not edited", async (_, saved) => {
  await savePrice({}, saved, watched);
  expect(update.mock.calls[0]![0]).not.toHaveProperty("watch");
  expect(editor.editorProps!.draft.watch?.price).toBe("50000");
});

it.each([
  ["another price", holding({ maxPrice: krw(40_000) })],
  ["another page", holding({ maxPrice: krw(50_000), url: "https://shop.example.test/mug" })],
  ["no such routine", null],
])("saves no price over %s, and reads the chat again to show it", async (_, now) => {
  refreshThread.mockRejectedValueOnce(new Error("Offline"));
  await savePrice({ price: "45000" }, watched, now);
  expect(update).not.toHaveBeenCalled();
  expect(editor.editorProps!.error).toBe(CHANGED);
  expect(editor.editorProps!.draft.watch?.price).toBe("45000");
  expect(refreshThread).toHaveBeenCalledWith("bot-1");
});

it("sends no price to a server that would drop it", async () => {
  me.mockResolvedValue({});
  act(() => editor.startRoutine());
  await saveWatch({ ...restock, price: "45000" });
  expect(create).not.toHaveBeenCalled();
  expect(editor.editorProps!.error).toBe("This server can't watch prices yet.");

  // Without a price it is the restock watch such a server knows.
  await saveWatch({ price: "" });
  expect(create).toHaveBeenCalledOnce();
});

it("sends a price once however often Save is pressed, and keeps it when that fails", async () => {
  update.mockRejectedValueOnce(new Error(OFFLINE));
  await savePrice({ price: "45000" }, watched, watched, 2);
  expect(update).toHaveBeenCalledOnce();
  expect(editor.editorProps!.error).toBe(OFFLINE);
  expect(editor.editorProps!.draft.watch?.price).toBe("45000");
  act(() => editor.editorProps!.onClearError());
  expect(editor.editorProps!.error).toBeNull();
});

it.each([
  ["the first price", "50000", 45_000, null],
  ["the first price, still there", "50000", 50_000, null],
  ["a third price", "47000", 45_000, null],
  ["the first price over another screen's", "50000", 40_000, CHANGED],
])("saves %s after a save whose answer was lost", async (_, price, held, error) => {
  update.mockRejectedValueOnce(new Error(OFFLINE));
  await savePrice({ price: "45000" });
  list.mockResolvedValue([holding({ maxPrice: krw(held) })]);
  await saveWatch({ price });
  expect(editor.editorProps!.error).toBe(error);
  expect(update).toHaveBeenCalledTimes(error ? 1 : 2);
  expect(editor.editorProps!.draft.watch?.price).toBe(price);
  if (error) return;
  expect(update.mock.lastCall![0].watch.maxPrice).toEqual(krw(Number(price)));
  // This one was answered, so the next save leaves the watch alone again.
  await saveWatch({});
  expect(update.mock.lastCall![0]).not.toHaveProperty("watch");
});
