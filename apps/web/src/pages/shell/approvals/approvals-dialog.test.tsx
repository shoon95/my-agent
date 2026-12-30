// @vitest-environment jsdom

import type { Messages } from "@lingui/core";
import { i18n } from "@lingui/core";
import type { PendingApprovals, WaitingApproval } from "@rakazo/contracts";
import { row, say } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { messages as korean } from "@rakazo/i18n/locales/ko/messages.po";
import { toast } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";

const client = vi.hoisted(() => ({
  runs: { approvals: vi.fn(), answerApprovals: vi.fn() },
  threads: { answer: vi.fn() },
  externalConversations: { answer: vi.fn() },
}));
vi.mock("../../../lib/query/rpc", () => ({
  rpc: client,
  rpcForSpace: () => client,
  createSpaceRpc: () => client,
  selectedSpaceId: () => null,
}));

import { SidebarApprovals } from "../sidebar/sidebar-approvals";
import { approvalPath } from "./approval-target";
import { ApprovalsDialog } from "./approvals-dialog";

const labels = { allow: "Allow once", always: "Always allow", deny: "Deny" };
const actions = Object.entries(labels).map(([id, label]) => ({ id, label }));
const ask = { kind: "ask", status: "pending", detail: "in full", actions, anySite: true };
const waiting = (id: string, fields: Partial<WaitingApproval> = {}, block: object = {}) =>
  ({
    bot: { id: "bot-1", name: "Worker", color: "#111111" },
    chat: { kind: "bot" },
    message: {
      id,
      runId: `run-${id}`,
      createdAt: new Date().toISOString(),
      blocks: [{ ...ask, text: `Do ${id}?`, approvalEffectId: `effect-${id}`, ...block }],
    },
    digest: `digest-${id}`,
    together: true,
    ...fields,
  }) as WaitingApproval;
const over = { status: "answered", answer: "deny", expired: true, expiredFor: "user-1" };
const missed = waiting("missed", {}, over);

let root: ReturnType<typeof createQueryRoot>;
let lists: PendingApprovals;
const wait = (cards: WaitingApproval[], expired: WaitingApproval[] = []) => {
  lists = { waiting: { cards, more: 0 }, expired: { cards: expired, more: 0 } };
};
const show = async (node: ReactNode) => {
  await act(async () => root.render(<QueryUserProvider value="user-1">{node}</QueryUserProvider>));
  await act(flush);
};
const open = vi.fn();
const dialog = <ApprovalsDialog onClose={() => {}} onOpenApproval={open} />;
const named = (role: string, name: string) =>
  [...document.querySelectorAll<HTMLElement>(role)].filter((node) => node.textContent === name);
const press = async (name: string, times = 1) => {
  const button = named("button", name).at(-1)!;
  await act(async () => {
    for (let i = 0; i < times; i++) button.click();
  });
  await act(flush);
};
const boxes = () => [...document.querySelectorAll<HTMLElement>('li [role="checkbox"]')];
const picked = () => boxes().map((box) => box.getAttribute("aria-checked") === "true");
const toggle = async (...indexes: number[]) => {
  for (const index of indexes) await act(async () => boxes()[index]!.click());
};
const replied = (outcomes: object) => ({
  results: Object.entries(outcomes).map(([messageId, outcome]) => ({ messageId, outcome })),
});
const together = client.runs.answerApprovals;
const cards = ["a", "b"].map((id) => {
  const { digest, message } = waiting(id);
  return { target: { botId: "bot-1" }, runId: message.runId, messageId: id, digest };
});
/** The one request that denies a and b as they were when they were picked. */
const denied = [{ answer: "deny", cards }];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // 카드의 상세가 접힐 만큼 긴지 잰다.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.clearAllMocks();
  client.runs.approvals.mockImplementation(async () => lists);
  root = createQueryRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it("names the way in by what waits, by missed ones alone, and not at all without either", async () => {
  const label = () => document.querySelector("button")?.getAttribute("aria-label");
  for (const [cards, expired, name] of [
    [[waiting("a"), waiting("b")], [missed], "Approvals, 2"],
    [[], [missed], "Approvals, Expired"],
    [[], [], undefined],
  ] as const) {
    wait([...cards], [...expired]);
    await show(<SidebarApprovals key={name} mini={false} onOpen={open} />);
    expect(label()).toBe(name);
  }
});

const side = { kind: "bot", sideThreadId: "side-1" } as const;
const group = { kind: "group", groupId: "group-1", name: "Ops" } as const;
const room = { kind: "external", externalConversationId: "room-1", name: "Room" } as const;
it.each([
  [{ kind: "bot" } as const, { botId: "bot-1" }, "/app/bot-1?m=a"],
  [side, { botId: "bot-1", sideThreadId: "side-1" }, "/app/bot-1"],
  [group, { groupId: "group-1" }, "/app/g/group-1?m=a"],
  [room, { externalConversationId: "room-1" }, "/app/c/room-1?space=space-1"],
])("answers and opens one card in its own chat: %o", async (chat, target, path) => {
  const card = waiting("a", { chat });
  wait([card, waiting("b")]);
  await show(dialog);
  expect(approvalPath(card, "space-1")).toBe(path);
  await act(async () => document.querySelector<HTMLElement>("li button")!.click());
  expect(open).toHaveBeenCalledWith(card);

  const answer =
    chat.kind === "external" ? client.externalConversations.answer : client.threads.answer;
  answer.mockImplementation(async () => wait([waiting("b")]));
  await act(async () => named("button", "Deny")[0]!.click());
  await act(flush);
  const input = { runId: "run-a", messageId: "a", approvalEffectId: "effect-a", answer: "deny" };
  expect(answer).toHaveBeenCalledWith({ ...target, ...input });
  expect(document.body.textContent).not.toContain("Do a?");
  expect(document.activeElement).toBe(document.querySelector("ul"));
  // A second press must not reach the card that moved up.
  expect(document.querySelector("ul")!.getAttribute("aria-busy")).toBe("true");
});

it("denies every picked card with one press, which a missed one cannot be", async () => {
  const values = { kind: "email", to: "a@example.test", subject: "Hi", body: "Hello" };
  const draft = { outgoingDraft: { source: "Mail", values, keys: { body: "body" } } };
  wait([waiting("a"), waiting("b", { together: false }, draft)], [missed]);
  // What opened the dialog, where focus must not go back to while it is open.
  document.body.appendChild(document.createElement("button")).focus();
  await show(dialog);
  expect(document.querySelectorAll("li")).toHaveLength(3);
  expect(named("button", "Do it again")).toHaveLength(1);
  await press("Select");
  expect(picked()).toEqual([false, false]);
  expect(document.querySelectorAll("li button")).toHaveLength(0);
  const names = boxes()[0]!.getAttribute("aria-labelledby")!.split(" ");
  expect(names.map((id) => document.getElementById(id)!.textContent).join()).toContain("Do a?");
  expect(document.querySelectorAll("button:disabled")).toHaveLength(2);
  await act(async () => document.querySelectorAll<HTMLElement>('[role="checkbox"]')[2]!.click());
  expect(picked()).toEqual([true, true]);
  await press("Deny");
  expect(named("h2", "Deny 2 requests?")).toHaveLength(1);
  together.mockImplementation(async () => {
    wait([]);
    return replied({ a: "done", b: "done" });
  });
  await press("Deny", 2);
  expect(together.mock.calls).toEqual([denied]);
  expect(document.body.textContent).toContain("Nothing is waiting on you here.");
  await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector("ul")));
});

it("allows together only what the server lets, and says in full what that is", async () => {
  wait([waiting("a"), waiting("b", { together: false })]);
  await show(dialog);
  await press("Select");
  await toggle(0, 1);
  const allow = () => named("button", "Allow once").at(-1) as HTMLButtonElement;
  expect(allow().disabled).toBe(true);
  expect(document.querySelector('[role="status"]')!.textContent).toBe(
    "2/2Can only be allowed one at a time (1)",
  );
  await toggle(1);
  expect(allow().disabled).toBe(false);
  await press("Allow once");
  const confirmation = document.querySelector('[role="alertdialog"]')!.textContent;
  expect(confirmation).toContain("Allow once (1)");
  expect(confirmation).toContain("Worker: Do a?in full");
});

it("keeps what a card folds a press away, before several are allowed at once", async () => {
  const detail = "Command: ls";
  const words = { detail: [row("Command", "ls").marks[0]!] };
  wait([waiting("a", {}, { detail, words, detailFolded: true }), waiting("b")]);
  await show(dialog);
  await press("Select");
  await toggle(0);
  await press("Allow once");
  const confirmation = document.querySelector('[role="alertdialog"]')!;
  const details = confirmation.querySelector("pre")!;
  expect(details.hidden).toBe(true);
  await act(async () => confirmation.querySelector<HTMLElement>("[aria-expanded]")!.click());
  expect(details.hidden).toBe(false);
  expect(details.textContent).toContain("ls");
});

it("asks in the app's language what one press would allow", async () => {
  i18n.loadAndActivate({ locale: "ko", messages: korean as Messages });
  const { text, marks } = say("createSpace", "Trip");
  wait([waiting("a", {}, { text, words: { text: marks } }), waiting("b")]);
  await show(dialog);
  await press("Select");
  await toggle(0);
  await press("이번만 허용");
  expect(document.body.textContent).toContain("Worker: “Trip” 스페이스를 만들까요?in full");
});

it("says why the list could not be read, and offers no picking for one card", async () => {
  root.queryClient.setDefaultOptions({ queries: { retry: false } });
  client.runs.approvals.mockRejectedValueOnce(new Error("The server had a problem"));
  await show(dialog);
  expect(document.body.textContent).toContain("The server had a problem");
  wait([waiting("a")]);
  await act(() => root.queryClient.invalidateQueries());
  await act(flush);
  expect(document.body.textContent).toContain("Do a?");
  expect(named("button", "Select")).toEqual([]);
});

it("keeps the confirmation open while the answer is on its way", async () => {
  wait([waiting("a"), waiting("b")]);
  await show(dialog);
  await press("Select");
  await toggle(0);
  await press("Deny");
  const reply = deferred<object>();
  together.mockReturnValueOnce(reply.promise);
  await press("Deny");
  await press("Cancel");
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await act(async () => reply.resolve(replied({ a: "done" })));
  await act(flush);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  // All of it is done, so picking is over too.
  expect(document.querySelector('[role="status"]')).toBeNull();
});

it("answers what the confirmation showed, once, after a card changed and a reply was lost", async () => {
  const warn = vi.spyOn(toast, "warning").mockReturnValue(0);
  wait([waiting("a"), waiting("b"), waiting("c")]);
  await show(dialog);
  await press("Select");
  await toggle(0, 1);
  await press("Deny");
  wait([waiting("a"), waiting("b", { digest: "other" }), waiting("c")]);
  together.mockRejectedValueOnce(new Error("The server had a problem"));
  await press("Deny");
  // The confirmation stays with the reason, and the list behind it no longer has b picked.
  expect(document.querySelector('[role="alert"]')!.textContent).toBe("The server had a problem");
  expect(picked()).toEqual([true, false, false]);
  together.mockResolvedValueOnce(replied({ a: "settled", b: "changed" }));
  await press("Deny");
  expect(together.mock.calls).toEqual([denied, denied]);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  const reasons = "No longer active (1)\nChanged after you selected it (1)";
  const description = { props: { children: reasons } };
  expect(warn.mock.calls[0]).toMatchObject(["Denied 0/2", { description }]);
  // Picking goes on for what is left, and ends once another tab leaves nothing to pick.
  expect(document.querySelector('[role="status"]')).not.toBeNull();
  wait([]);
  await act(() => root.queryClient.invalidateQueries());
  await act(flush);
  expect(document.querySelector('[role="status"]')).toBeNull();
});
