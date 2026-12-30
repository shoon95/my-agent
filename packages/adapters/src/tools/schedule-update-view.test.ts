import { expect, it } from "vitest";
import { buildApprovalAskBlock } from "../approvals/approval-ask.js";
import { askCard, inSightOf } from "../approvals/card-test-utils.js";
import { routineUpdateCard } from "./schedule-update-view.js";

const PLAN = {
  name: "Reports",
  active: true,
  crons: [],
  oneShot: false,
  timezone: "UTC",
  nextRunAt: null,
  changes: {},
};

it("keeps every short change on a card that long instructions fill", () => {
  const changes = {
    prompt: { before: "a".repeat(2_600), after: "b".repeat(2_600) },
    sendToMessagingApp: { before: false, after: true },
  };
  const summary = routineUpdateCard({ ...PLAN, changes }, "Reports", {}, []);
  const { detail } = askCard(
    buildApprovalAskBlock("e", "schedule_update", {}, [], { summary, reviewReason: "까닭이에요." }),
  );
  expect(detail).toMatch(/: On\n/);
  expect(detail).toContain("b".repeat(2_600));
});

it("shows which events an update watches, and keeps what narrows them in the details", () => {
  const args = {
    routineId: "r",
    watch: {
      kind: "mcp",
      everyMinutes: 15,
      mcpEvent: { serverId: "server-1", name: "report.ready" },
      contains: "invoice",
    },
  };
  const plan = {
    ...PLAN,
    everyMinutes: 15,
  };
  const summary = routineUpdateCard(plan, "Reports", args, []);
  const block = askCard(buildApprovalAskBlock("e", "schedule_update", args, [], { summary }));
  expect(inSightOf(block)).toEqual(
    expect.arrayContaining(["What to watch: report.ready", "Check every: 15 minutes"]),
  );
  expect(block.detail).toContain("server-1");
  expect(block.detail).toContain("Only when it contains: invoice");
  expect(block.detail?.match(/Check every/g)).toHaveLength(1);
});

it("shows the new time of a routine and keeps the old one in the details", () => {
  const changes = {
    schedule: { before: "Every day at 8:00 AM", after: "Weekdays at 9:00 AM" },
    everyMinutes: { before: 30, after: null },
  };
  const plan = { ...PLAN, crons: ["0 9 * * 1-5"], changes };
  const summary = routineUpdateCard(plan, "Reports", {}, []);
  const block = askCard(buildApprovalAskBlock("e", "schedule_update", {}, [], { summary }));
  expect(inSightOf(block).join("\n")).toMatch(/^Schedule: Weekdays/m);
  expect(inSightOf(block).join("\n")).not.toContain("Current");
  expect(block.detail).toContain("Current · Schedule: Every day at 8:00 AM");
  expect(block.detail).toContain("Current · Check every: 30 minutes");
});

it("shows the interval a watch keeps when a call leaves it out, and what it no longer does", () => {
  const watch = { kind: "mcp", mcpEvent: { serverId: "server-1", name: "report.ready" } };
  const args = { routineId: "r", watch: { ...watch, loud: false, contains: "" } };
  const saved = { ...watch, everyMinutes: 30, loud: false };
  const plan = { ...PLAN, everyMinutes: 30, watch: saved };
  const summary = routineUpdateCard(plan, "Reports", args, []);
  const block = askCard(buildApprovalAskBlock("e", "schedule_update", args, [], { summary }));
  expect(inSightOf(block)).toContain("Check every: 30 minutes");
  expect(block.detail).not.toContain("15 minutes");
  expect(block.detail).toMatch(/: false$/m);
  expect(block.detail).toContain("Only when it contains: None");
});
