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
  const before = { ...saved, loud: true, contains: "prod", where: { result: "failure" } };
  const changes = { watch: { before, after: saved } };
  const plan = { ...PLAN, everyMinutes: 30, watch: saved, changes };
  const summary = routineUpdateCard(plan, "Reports", args, []);
  const block = askCard(buildApprovalAskBlock("e", "schedule_update", args, [], { summary }));
  expect(inSightOf(block)).toContain("Check every: 30 minutes");
  expect(block.detail).not.toContain("15 minutes");
  expect(block.detail).toMatch(/: Off$/m);
  expect(block.detail?.match(/: None$/gm)).toHaveLength(2);
});

const LONG = "Read the board and tell me. ".repeat(200);
const RUN_ON = "read the board and tell me, ".repeat(200);
const steps = (at: string) =>
  [1, 2, 3, 4, 5, 6, 7].map((n) => `${"x ".repeat(140)}${n}. Step ${n} at ${at}. `).join("");
const crowded = (at: string) =>
  Array.from({ length: 20 }, (_, n) => {
    const kept = `${"y".repeat(56)} ${n + 1}. `;
    return `${kept}${"z".repeat(36)}. Step ${n + 1} at ${at}. ${"w".repeat(58)}. `;
  }).join("");

it.each([
  {
    change: "two sentences far apart",
    before: `Start at 7. ${LONG}Stop at 9.`,
    after: `Start at 8. ${LONG}Stop at 11.`,
    was: ["Start at 7.", "Stop at 9."],
    is: ["Start at 8.", "Stop at 11."],
  },
  {
    change: "the order of two sentences",
    before: `${LONG}Check it. Send it. End.`,
    after: `${LONG}Send it. Check it. End.`,
    was: ["Check it. Send it."],
    is: ["Send it. Check it."],
  },
  {
    change: "the end of text without sentences",
    before: `${RUN_ON}until 9`,
    after: `${RUN_ON}until 11`,
    was: ["until 9"],
    is: ["until 11"],
  },
  {
    change: "many sentences between long ones",
    before: steps("noon"),
    after: steps("night"),
    was: ["Step 1 at noon.", "Step 7 at noon."],
    is: ["Step 1 at night.", "Step 7 at night."],
  },
  {
    change: "more sentences than fit with what stands next to them",
    before: crowded("noon"),
    after: crowded("night"),
    was: ["Step 1 at noon.", "Step 20 at noon."],
    is: ["Step 1 at night.", "Step 20 at night."],
  },
])("shows a change of $change in instructions longer than a card", ({ before, after, was, is }) => {
  const changes = { prompt: { before, after } };
  const summary = routineUpdateCard({ ...PLAN, changes }, "Reports", {}, []);
  const { detail } = askCard(buildApprovalAskBlock("e", "schedule_update", {}, [], { summary }));
  const [now, old] = (detail ?? "").split("Current · Instructions: ");
  for (const words of is) expect(now).toContain(words);
  for (const words of was) expect(old).toContain(words);
});

it("keeps the next run that a new first run replaces in the details", () => {
  const changes = { nextRun: { before: "2026-08-03 08:00", after: "2026-09-07 08:00" } };
  const plan = { ...PLAN, crons: ["0 8 * * 1"], changes };
  const card = (args: Record<string, unknown>) =>
    askCard(
      buildApprovalAskBlock("e", "schedule_update", args, [], {
        summary: routineUpdateCard(plan, "Reports", args, []),
      }),
    );
  const block = card({ startAt: "2026-09-07" });
  expect(block.detail).toContain("Current · Next run: 2026-08-03 08:00");
  expect(inSightOf(block).join("\n")).not.toContain("Current");
  expect(card({}).detail).not.toContain("Current");
});
