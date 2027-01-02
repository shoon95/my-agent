import type { ActionApprovalRule, Actor } from "@rakazo/contracts";
import { approvalRuleLabel } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { listedApprovalRules } from "./approval-rule-servers.js";

const actor = { userId: "user-1", spaceId: "space-1" } as Actor;
const rule = (matchValue: string, matchKind = "tool") => ({
  id: matchValue,
  effect: "always_allow",
  matchKind,
  matchValue,
  createdAt: new Date("2026-12-24T01:00:00Z"),
});

function listed(
  servers: { slug: string; name: string }[],
  rows: ReturnType<typeof rule>[],
): { findMany: ReturnType<typeof vi.fn>; rules: Promise<ActionApprovalRule[]> } {
  const findMany = vi.fn(async () => servers.map((server) => ({ id: server.slug, ...server })));
  const prisma = { mcpServer: { findMany } } as unknown as Parameters<
    typeof listedApprovalRules
  >[0];
  return { findMany, rules: listedApprovalRules(prisma, actor, rows) };
}

describe("listed approval rules", () => {
  it("names the server of a tool rule as the approval card does", async () => {
    const servers = [
      { slug: "team", name: "Team" },
      { slug: "team__cal", name: "Slack" },
      { slug: "integration-136e3e21", name: "Slack" },
    ];
    const { rules } = listed(servers, [
      rule("mcp__team__add_note"),
      rule("mcp__team__cal__createEvent"),
      rule("MCP__integration-136e3e21__send_message"),
      rule("mcp__gone__send_message"),
      rule("web_fetch"),
      rule('app-tool/["composio","gmail","GMAIL_SEND_EMAIL"]'),
      rule("mcp__team__add.example", "site"),
    ]);
    expect((await rules).map(approvalRuleLabel)).toEqual([
      "Add note · Team",
      "Create event · Slack (team__cal)",
      "Send message · Slack (integration-136e3e21)",
      "Mcp  gone  send message",
      "Web fetch",
      "Gmail · Send email",
      "mcp__team__add.example",
    ]);
  });

  it("names the routine of a rule for one, when the member may see it", async () => {
    const findMany = vi.fn(async () => [{ id: "routine-1", name: "Morning news" }]);
    const rules = await listedApprovalRules(
      { routine: { findMany } } as unknown as Parameters<typeof listedApprovalRules>[0],
      actor,
      [
        rule('routine-tool/["schedule_update","routine-1"]'),
        rule('routine-tool/["schedule_update","gone"]'),
      ],
    );
    expect(rules.map(approvalRuleLabel)).toEqual([
      "Schedule update · Morning news",
      "Schedule update · One routine",
    ]);
    expect(findMany.mock.calls[0]).toMatchObject([
      { where: { id: { in: ["routine-1", "gone"] }, spaceId: "space-1" } },
    ]);
  });

  it("names no server when two have the slug, since the rule is for both", async () => {
    const servers = [
      { slug: "my__notes", name: "Company" },
      { slug: "my", name: "Mine" },
      { slug: "My__Notes", name: "Personal" },
    ];
    const { rules } = listed(servers, [rule("mcp__my__notes__read"), rule("mcp__my__read")]);
    expect((await rules).map(({ server }) => server?.name)).toEqual([undefined, "Mine"]);
  });

  it("reads no server when no rule is for one, and leaves the rule as it is", async () => {
    const { findMany, rules } = listed([], [rule("web_fetch")]);
    expect(await rules).toEqual([{ ...rule("web_fetch"), createdAt: "2026-12-24T01:00:00.000Z" }]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
