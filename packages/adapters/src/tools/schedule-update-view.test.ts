import { expect, it } from "vitest";
import { buildApprovalAskBlock } from "../approvals/approval-ask.js";
import { askCard, inSightOf } from "../approvals/card-test-utils.js";
import { routineUpdateCard } from "./schedule-update-view.js";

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
    name: "Reports",
    active: true,
    crons: [],
    oneShot: false,
    timezone: "UTC",
    nextRunAt: null,
    everyMinutes: 15,
    changes: {},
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
