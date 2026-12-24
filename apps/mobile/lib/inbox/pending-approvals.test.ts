import type { WaitingApproval } from "@rakazo/contracts";
import { CARD_NOT_WAITING_ERROR } from "@rakazo/core";
import { errorText } from "@rakazo/i18n/user-error";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../api/api", () => ({
  currentApiBase: () => "https://app.example.test",
  selectedSpaceId: () => "space-a",
  rpc: vi.fn(),
}));
vi.mock("../api/session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("../query/screen-query", () => ({ useScreenQuery: vi.fn() }));
vi.mock("../native/haptics", () => ({ hapticSuccess: vi.fn() }));

import { rpc } from "../api/api";
import { answerApproval } from "../cards/answer-approval";
import { allowedRunBots, forgetAllowedRuns } from "../personal-calendar/allowed-runs";
import { queryClient, rpcQuery } from "../query/query";
import {
  answerPendingApproval,
  pendingApprovalCount,
  pendingApprovalHref,
} from "./pending-approvals";

const card = (id: string, chat: WaitingApproval["chat"] = { kind: "bot" }) =>
  ({
    bot: { id: "bot-1", name: "Worker", color: "#111111" },
    chat,
    message: {
      id,
      runId: `run-${id}`,
      blocks: [{ kind: "ask", text: "Send it?", approvalEffectId: `effect-${id}` }],
    },
  }) as WaitingApproval;
const lists = (waiting: WaitingApproval[], expired: WaitingApproval[] = [], more = 0) => ({
  waiting: { cards: waiting, more },
  expired: { cards: expired, more: 0 },
});
const key = () => rpcQuery("runs/approvals").queryKey;
const left = () => queryClient.getQueryData(key())?.waiting.cards.map((item) => item.message.id);

beforeEach(() => {
  queryClient.setQueryData(key(), lists([card("a"), card("b")]));
});
afterEach(() => {
  queryClient.clear();
  forgetAllowedRuns();
  vi.mocked(rpc).mockReset();
});

it("counts only what waits, and says when only missed ones are left", () => {
  expect(pendingApprovalCount(undefined)).toBeUndefined();
  expect(pendingApprovalCount(lists([]))).toBeUndefined();
  expect(pendingApprovalCount(lists([], [card("a")]))).toBe(0);
  expect(pendingApprovalCount(lists([card("a")], [card("b")], 4))).toBe(5);
});

const side = { sideThreadId: "side-1" };
const room = { externalConversationId: "room-1" };
it.each<[WaitingApproval["chat"], object, string?]>([
  [{ kind: "bot" }, { botId: "bot-1" }, "/thread"],
  [{ kind: "bot", ...side }, { botId: "bot-1", ...side }, "/thread"],
  [{ kind: "group", groupId: "group-1", name: "Ops" }, { groupId: "group-1" }, "/group-thread"],
  [{ kind: "external", ...room, name: "Room" }, room],
])("answers and opens a card in its own chat: %o", async (chat, target, pathname) => {
  const params = { ...target, name: chat.kind === "bot" ? "Worker" : chat.name, messageId: "a" };
  const item = card("a", chat);
  expect(pendingApprovalHref(item)).toEqual(pathname && { pathname, params });
  await answerPendingApproval(item, "allow");
  expect(rpc).toHaveBeenCalledWith(
    chat.kind === "external" ? "externalConversations/answer" : "threads/answer",
    { ...target, runId: "run-a", messageId: "a", approvalEffectId: "effect-a", answer: "allow" },
  );
  expect(left()).toEqual(["b"]);
});

it("reads the list again after a draft card sends its own answer, taken or refused", async () => {
  const input = { runId: "run-a", messageId: "a", answer: "allow" };
  for (const send of [
    vi.fn().mockResolvedValue({}),
    vi.fn().mockRejectedValue(new Error(CARD_NOT_WAITING_ERROR)),
  ]) {
    queryClient.setQueryData(key(), lists([card("a")]));
    await answerApproval(send, { botId: "bot-1" }, input).catch(() => undefined);
    expect(send).toHaveBeenCalledWith("threads/answer", { botId: "bot-1", ...input });
    await vi.waitFor(() => expect(queryClient.getQueryState(key())?.isInvalidated).toBe(true));
  }
});

it("remembers whose run was allowed, even when the reply is lost, and not one denied", async () => {
  await answerPendingApproval(card("a"), "deny");
  expect(allowedRunBots()).toEqual([]);
  vi.mocked(rpc).mockRejectedValueOnce(new Error("offline"));
  await answerPendingApproval(card("b"), "allow").catch(() => undefined);
  expect(allowedRunBots()).toEqual(["bot-1"]);
});

it("forgets a run whose card the server refused, unless an earlier press may have been taken", async () => {
  const refused = Object.assign(new Error(CARD_NOT_WAITING_ERROR), { status: 409 });
  const press = () => answerPendingApproval(card("a"), "allow").catch(() => undefined);
  vi.mocked(rpc).mockRejectedValueOnce(refused);
  await press();
  expect(allowedRunBots()).toEqual([]);
  vi.mocked(rpc).mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(refused);
  await press();
  await press();
  expect(allowedRunBots()).toEqual(["bot-1"]);
  await answerPendingApproval(card("a"), "deny");
  expect(allowedRunBots()).toEqual([]);
});

it("keeps a refused card until the list is read again, and says the request is over", async () => {
  vi.mocked(rpc).mockRejectedValueOnce(new Error(CARD_NOT_WAITING_ERROR));
  const error = await answerPendingApproval(card("a"), "allow").catch((cause) => cause);
  expect(errorText(error)).toBe("No longer active");
  expect(left()).toEqual(["a", "b"]);
  await vi.waitFor(() => expect(queryClient.getQueryState(key())?.isInvalidated).toBe(true));
});
