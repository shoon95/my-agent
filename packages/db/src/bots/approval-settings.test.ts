import { APPROVAL_RULES_CHANGED, connectionToolRuleValue } from "@rakazo/contracts";
import { appToolApprovalKey } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { connectionIn, mcpServerIn } from "../spaces/organization-items.js";
import {
  currentStandingApproval,
  findAutoReviewPreference,
  listApprovalRules,
  removeApprovalRule,
  saveApprovalRule,
  saveAutoReviewPreference,
  saveStandingApproval,
} from "./approval-settings.js";
import { accountToolName } from "./earlier-allowances.js";

const scope = { userId: "user", spaceId: "space" };
const rule = { effect: "always_allow", matchKind: "tool", matchValue: "send" };

function confirmationsClient({ overridden = false, restricted = false } = {}) {
  const table = () => ({
    findMany: vi.fn().mockResolvedValue([]),
    findUnique: vi.fn().mockResolvedValue(null),
    upsert: vi.fn().mockResolvedValue({ id: "row" }),
    deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
  });
  const tables = {
    actionApprovalRule: table(),
    userActionApprovalRule: table(),
    actionAutoReviewPreference: table(),
    userActionAutoReviewPreference: table(),
  };
  const spaceSettingOverride = {
    findUnique: vi.fn().mockResolvedValue(overridden ? { setting: "confirmations" } : null),
  };
  const prisma = {
    ...tables,
    space: {
      findUniqueOrThrow: async () => ({
        organization: { allowNeverAsk: !restricted, allowPermanentApprovals: !restricted },
      }),
    },
    spaceSettingOverride,
    mcpServer: table(),
    connection: table(),
    $queryRaw: vi.fn().mockResolvedValue([{ locked: 1 }]),
  } as unknown as PrismaClient;
  return { prisma, ...tables, spaceSettingOverride };
}

describe("approval rules", () => {
  it.each([false, true])(
    "enforces organization limits without deleting stricter rules (override: %s)",
    async (overridden) => {
      const client = confirmationsClient({ overridden, restricted: true });
      const rules = overridden ? client.actionApprovalRule : client.userActionApprovalRule;
      const preferences = overridden
        ? client.actionAutoReviewPreference
        : client.userActionAutoReviewPreference;
      const block = { ...rule, matchValue: "delete", effect: "deny" };
      const never = { enabled: true, skipApprovals: true };
      const ask = { enabled: false, skipApprovals: false };
      preferences.findUnique.mockResolvedValue(never);
      rules.findMany.mockResolvedValue([rule, block]);
      await expect(listApprovalRules(client.prisma, scope)).resolves.toEqual([block]);
      await expect(findAutoReviewPreference(client.prisma, scope)).resolves.toEqual(ask);
      await expect(
        saveAutoReviewPreference(client.prisma, scope, never, ask),
      ).rejects.toMatchObject({ kind: "FORBIDDEN" });
      await expect(saveStandingApproval(client.prisma, scope, rule)).rejects.toMatchObject({
        kind: "FORBIDDEN",
      });
      expect(rules.deleteMany).not.toHaveBeenCalled();
      expect(preferences.upsert).not.toHaveBeenCalled();
    },
  );

  it("follow the account when the Space has no override", async () => {
    const client = confirmationsClient();

    await listApprovalRules(client.prisma, scope);
    await saveApprovalRule(client.prisma, scope, rule);
    await removeApprovalRule(client.prisma, scope, "rule-1");

    expect(client.userActionApprovalRule.findMany).toHaveBeenCalledWith({
      where: { userId: "user" },
      orderBy: { createdAt: "asc" },
    });
    expect(client.userActionApprovalRule.upsert).toHaveBeenCalledWith({
      where: { userId_effect_matchKind_matchValue: { userId: "user", ...rule } },
      create: { userId: "user", ...rule },
      update: {},
    });
    expect(client.userActionApprovalRule.deleteMany).toHaveBeenCalledWith({
      where: { id: "rule-1", userId: "user" },
    });
    expect(client.actionApprovalRule.findMany).not.toHaveBeenCalled();
    expect(client.actionApprovalRule.upsert).not.toHaveBeenCalled();
    expect(client.actionApprovalRule.deleteMany).not.toHaveBeenCalled();
  });

  it("replace every other rule for the same match, including case variants", async () => {
    const client = confirmationsClient();
    client.userActionApprovalRule.findMany.mockResolvedValueOnce([
      { id: "same", effect: "always_allow", matchValue: "send" },
      { id: "upper", effect: "always_allow", matchValue: "SEND" },
      { id: "ask", effect: "require_approval", matchValue: "Send" },
      { id: "other", effect: "always_allow", matchValue: "send_email" },
    ]);

    await saveApprovalRule(client.prisma, scope, rule);

    expect(client.userActionApprovalRule.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["upper", "ask"] } },
    });
  });

  it("refuse to replace a rule that asks about every site when a card allows every site", async () => {
    const everySite = { matchKind: "site", matchValue: "*" };
    const asking = confirmationsClient();
    asking.userActionApprovalRule.findMany.mockResolvedValue([
      { id: "rule", effect: "require_approval", ...everySite },
    ]);
    await expect(saveStandingApproval(asking.prisma, scope, everySite)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(asking.userActionApprovalRule.deleteMany).not.toHaveBeenCalled();

    const allowing = confirmationsClient();
    allowing.userActionApprovalRule.findMany.mockResolvedValue([
      { id: "rule", effect: "always_allow", ...everySite },
    ]);
    await saveStandingApproval(allowing.prisma, scope, everySite);
    expect(allowing.userActionApprovalRule.upsert).toHaveBeenCalledTimes(1);
  });

  it("lock, compare and save by the match value as its row stores it", async () => {
    const client = confirmationsClient();
    const stored = { ...rule, matchValue: "a\uFFFDb" };

    await saveApprovalRule(client.prisma, scope, { ...rule, matchValue: "a\u0000b" });

    // The member's settings row lock is the first raw query; the rule's own lock is the second.
    const lock = vi.mocked(client.prisma.$queryRaw).mock.calls[1]?.[0] as { values: unknown[] };
    expect(lock.values).toEqual(["approval-rule:account:user:tool:a\uFFFDb"]);
    expect(client.userActionApprovalRule.upsert).toHaveBeenCalledWith({
      where: { userId_effect_matchKind_matchValue: { userId: "user", ...stored } },
      create: { userId: "user", ...stored },
      update: {},
    });
  });

  it("use the Space's own copy when it overrides confirmations", async () => {
    const client = confirmationsClient({ overridden: true });

    await listApprovalRules(client.prisma, scope);
    await saveApprovalRule(client.prisma, scope, rule);
    await removeApprovalRule(client.prisma, scope, "rule-1");

    const owner = { spaceId: "space", createdByUserId: "user" };
    expect(client.actionApprovalRule.findMany).toHaveBeenCalledWith({
      where: owner,
      orderBy: { createdAt: "asc" },
    });
    expect(client.actionApprovalRule.upsert).toHaveBeenCalledWith({
      where: { spaceId_createdByUserId_effect_matchKind_matchValue: { ...owner, ...rule } },
      create: { ...owner, ...rule },
      update: {},
    });
    expect(client.actionApprovalRule.deleteMany).toHaveBeenCalledWith({
      where: { id: "rule-1", ...owner },
    });
    expect(client.userActionApprovalRule.findMany).not.toHaveBeenCalled();
  });

  it("leave out only an allowance older than the connection it would reach", async () => {
    // Saved rules hold these names, so another way to make them would lose every one.
    expect(accountToolName("GMAIL_SEND_EMAIL", "account-1")).toBe(
      "GMAIL_SEND_EMAIL__c13462c0cbca92b4",
    );
    const client = confirmationsClient();
    const action = { connectionId: "server", path: "tools.notes.rename", connectionName: "Notes" };
    const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 0, minute));
    const named = (matchValue: string, minute: number, effect = "always_allow") => ({
      ...{ effect, matchKind: "tool", matchValue, createdAt: at(minute) },
    });
    vi.mocked(client.prisma.mcpServer.findMany).mockResolvedValue([
      { id: "server", slug: "calendar", createdAt: at(5) },
      { id: "mail", slug: "Mail", createdAt: at(5) },
    ] as never);
    vi.mocked(client.prisma.connection.findMany).mockResolvedValue([
      {
        id: "new",
        connectorId: "composio",
        provider: "GMAIL",
        status: "connected",
        createdAt: at(5),
      },
      {
        id: "old",
        connectorId: "composio",
        provider: "SLACK",
        status: "connected",
        createdAt: at(0),
      },
      {
        id: "second",
        connectorId: "composio",
        provider: "SLACK",
        status: "connected",
        createdAt: at(5),
      },
      {
        id: "expired",
        connectorId: "composio",
        provider: "NOTION",
        status: "error",
        createdAt: at(0),
      },
      {
        id: "ours",
        organizationId: "org",
        connectorId: "composio",
        provider: "GMAIL",
        status: "connected",
        createdAt: at(0),
      },
      {
        id: "drive",
        connectorId: "pipedream",
        provider: "DRIVE",
        status: "connected",
        createdAt: at(5),
      },
      ...[
        ["pipedream", "GMAIL", 0] as const,
        ["composio", "GITHUB", 0] as const,
        ["composio", "GITHUB_MCP", 5] as const,
        // The same app twice, signed out on one connector.
        ["composio", "LINEAR", 0] as const,
        ["pipedream", "LINEAR", 3, "error"] as const,
        ["pipedream", "TRELLO", 0] as const,
        ["composio", "TRELLO", 5, "pending"] as const,
      ].map(([connectorId, provider, minute, status = "connected"]) => ({
        ...{ id: `${connectorId}-${provider}`, connectorId, provider },
        ...{ status, createdAt: at(minute) },
      })),
    ] as never);
    const long = `GMAIL_${"X".repeat(50)}`;
    const batched = (connectionId: string, minute: number, effect?: string) => ({
      ...named(connectionToolRuleValue({ ...action, connectionId }), minute, effect),
      matchKind: "connection_tool",
    });
    const ofApp = (connectorId: string, resourceId: string) =>
      appToolApprovalKey({ connectionId: "any", connectorId, resourceId, toolName: "send" })!;
    const kept = [
      named("mcp__calendar__create", 6),
      named("GMAIL_SEND_EMAIL", 6),
      named(accountToolName("GMAIL_SEND_EMAIL", "new"), 6),
      named("GMAIL_DELETE_EMAIL", 1, "require_approval"),
      // Another account's own name, and an app's name while the account it was given to is there.
      named(accountToolName("GMAIL_SEND_EMAIL", "gone"), 1),
      named(accountToolName("SLACK_SEND", "old"), 1),
      named(accountToolName("GMAIL_SEND_EMAIL", "ours"), 1),
      named("SLACK_SEND", 1),
      named(ofApp("composio", "SLACK"), 1),
      named(ofApp("pipedream", "DRIVE"), 6),
      named(ofApp("composio", "DRIVE"), 1),
      named(ofApp("pipedream", "DRIVE"), 1, "deny"),
      named("GMAILER_SEND", 1),
      named("mcp__calendar__delete", 1, "require_approval"),
      named("mcp__calendar__share", 1, "deny"),
      // Another server's slug, one no server has now, and a tool that is no server's.
      named("mcp__calendar-2__create", 1),
      named("mcp__gone__create", 1),
      named("web_fetch", 1),
      batched("server", 6),
      batched("server", 1, "deny"),
      batched("gone", 1),
      named("GITHUB_LIST_REPOS", 1),
      named("LINEAR_CREATE_ISSUE", 4),
      named("TRELLO_CREATE_CARD", 6),
      named(accountToolName("SLACK_SEND", "old").toLowerCase(), 1),
    ];
    const earlier = [
      named("mcp__calendar__create_event", 4),
      named("mcp__calendar__update", 5),
      named("MCP__mail__send", 4),
      named("GMAIL_SEND_EMAIL", 4),
      named(accountToolName("GMAIL_SEND_EMAIL", "new"), 5),
      named(accountToolName(long, "new"), 4),
      named(accountToolName("SLACK_SEND", "second"), 4),
      named(ofApp("pipedream", "DRIVE"), 4),
      // Nobody has signed in to it again yet, so it cannot stand for the account of the rule.
      named("NOTION_CREATE", 1),
      batched("server", 4),
      // A new login began on one connector, though it has not finished.
      named("TRELLO_CREATE_CARD", 4),
      // GITHUB, which was there before, does not own these.
      named("GITHUB_MCP_LIST_REPOS", 1),
      // The gate would match these to the action's own name whatever their case.
      named(accountToolName("GMAIL_SEND_EMAIL", "new").toLowerCase(), 4),
      named(accountToolName(long, "new").toLowerCase(), 4),
      named(accountToolName("drive-upload", "drive").toUpperCase(), 4),
    ];
    // An answer to a card counts from when the card was made, not from when it was given.
    const answered = (minute: number, ...tools: Array<string | typeof action>) =>
      currentStandingApproval(client.prisma, scope, at(minute), tools);
    vi.mocked(client.prisma.mcpServer.findUnique).mockResolvedValue({
      organizationId: null,
    } as never);
    await expect(answered(4, "GMAIL_SEND_EMAIL", "web_fetch")).resolves.toEqual(["web_fetch"]);
    await expect(answered(6, "GMAIL_SEND_EMAIL")).resolves.toEqual(["GMAIL_SEND_EMAIL"]);
    await expect(answered(4, "TRELLO_CREATE_CARD")).resolves.toEqual([]);
    await expect(answered(4, action)).resolves.toEqual([]);
    await expect(answered(6, action)).resolves.toEqual([action]);

    client.userActionApprovalRule.findMany.mockResolvedValue([...earlier, ...kept]);
    await expect(listApprovalRules(client.prisma, scope)).resolves.toEqual(kept);
    // Another member's connection must not stand for one of theirs, even in a read as the system.
    expect(client.prisma.mcpServer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: mcpServerIn(scope) }),
    );
    expect(client.prisma.connection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ...connectionIn(scope), status: { not: "revoked" } } }),
    );
  });

  it("act on the named copy whatever applies in the Space", async () => {
    const client = confirmationsClient({ overridden: true });

    await listApprovalRules(client.prisma, scope, "account");

    expect(client.spaceSettingOverride.findUnique).not.toHaveBeenCalled();
    expect(client.userActionApprovalRule.findMany).toHaveBeenCalled();
    expect(client.actionApprovalRule.findMany).not.toHaveBeenCalled();
  });

  it("rejects a requested scope that disagrees with the displayed target", async () => {
    const client = confirmationsClient({ overridden: true });

    await expect(
      saveApprovalRule(client.prisma, scope, rule, "account", {
        scope: "space",
        spaceId: scope.spaceId,
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: APPROVAL_RULES_CHANGED });
  });

  it("rejects saving always_allow for a renamed MCP continuation while allowing deny", async () => {
    const client = confirmationsClient();

    await expect(
      saveApprovalRule(client.prisma, scope, {
        effect: "always_allow",
        matchKind: "tool",
        matchValue: "installed__install-1__resume",
      }),
    ).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    expect(client.userActionApprovalRule.upsert).not.toHaveBeenCalled();

    await saveApprovalRule(client.prisma, scope, {
      effect: "deny",
      matchKind: "tool",
      matchValue: "installed__install-1__resume",
    });
    expect(client.userActionApprovalRule.upsert).toHaveBeenCalledTimes(1);
  });

  it("rejects resetting a displayed rule that no longer exists", async () => {
    const client = confirmationsClient({ overridden: true });
    client.actionApprovalRule.deleteMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      removeApprovalRule(client.prisma, scope, "rule-1", undefined, {
        scope: "space",
        spaceId: scope.spaceId,
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: APPROVAL_RULES_CHANGED });
  });
});

describe("auto review", () => {
  it("refuses a mode change when the Space no longer uses its own approvals", async () => {
    const client = confirmationsClient();
    await expect(
      saveAutoReviewPreference(
        client.prisma,
        scope,
        { enabled: true },
        { enabled: false, skipApprovals: false },
        "space",
        { scope: "space", spaceId: scope.spaceId },
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: APPROVAL_RULES_CHANGED });
    expect(client.actionAutoReviewPreference.upsert).not.toHaveBeenCalled();
    expect(client.userActionAutoReviewPreference.upsert).not.toHaveBeenCalled();
  });

  it("reads and writes the account's choice when the Space follows it", async () => {
    const client = confirmationsClient();
    client.userActionAutoReviewPreference.findUnique.mockResolvedValue({
      enabled: true,
      skipApprovals: false,
    });

    await expect(findAutoReviewPreference(client.prisma, scope)).resolves.toEqual({
      enabled: true,
      skipApprovals: false,
    });
    await saveAutoReviewPreference(
      client.prisma,
      scope,
      { skipApprovals: true },
      { enabled: false, skipApprovals: false },
    );

    expect(client.userActionAutoReviewPreference.upsert).toHaveBeenCalledWith({
      where: { userId: "user" },
      create: { userId: "user", enabled: false, skipApprovals: true },
      update: { skipApprovals: true },
    });
    expect(client.actionAutoReviewPreference.findUnique).not.toHaveBeenCalled();
    expect(client.actionAutoReviewPreference.upsert).not.toHaveBeenCalled();
  });

  it("locks the account's approvals after the member's settings and before writing its mode", async () => {
    const client = confirmationsClient();

    await saveAutoReviewPreference(
      client.prisma,
      scope,
      { skipApprovals: true },
      { enabled: false, skipApprovals: false },
    );

    const locks = vi.mocked(client.prisma.$queryRaw).mock;
    const locked = (text: string) =>
      locks.calls.findIndex((call) => JSON.stringify(call[0]).includes(text));
    expect(locked("space_members")).toBeGreaterThanOrEqual(0);
    expect(locked("space_members")).toBeLessThan(locked("approval-account"));
    expect(locks.invocationCallOrder[locked("approval-account")]).toBeLessThan(
      client.userActionAutoReviewPreference.upsert.mock.invocationCallOrder[0]!,
    );
  });

  it("writes the Space's own choice when asked for the Space", async () => {
    const client = confirmationsClient();

    await saveAutoReviewPreference(
      client.prisma,
      scope,
      { enabled: true },
      { enabled: false, skipApprovals: false },
      "space",
    );

    expect(client.actionAutoReviewPreference.upsert).toHaveBeenCalledWith({
      where: { spaceId_userId: { spaceId: "space", userId: "user" } },
      create: { spaceId: "space", userId: "user", enabled: true, skipApprovals: false },
      update: { enabled: true },
    });
    expect(client.userActionAutoReviewPreference.upsert).not.toHaveBeenCalled();
  });
});
