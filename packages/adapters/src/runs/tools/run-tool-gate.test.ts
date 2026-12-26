import type * as Core from "@rakazo/core";
import { locationSecrets } from "@rakazo/core";
import type * as Db from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { approvalPausedToolResult } from "../../approvals/approval-effect.js";
import { recordEffect } from "../lifecycle/run-effects.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";

const plans = vi.hoisted(() => [] as string[]);
const reviewOnly = vi.hoisted(() => [] as (boolean | undefined)[]);
vi.mock("@rakazo/core", async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return {
    ...core,
    planActionGate: (input: Parameters<typeof core.planActionGate>[0]) => {
      const plan = core.planActionGate(input);
      plans.push(plan);
      reviewOnly.push(input.reviewOnly);
      return plan;
    },
  };
});
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  recordAuditEvent: vi.fn(async () => {}),
}));
// Recording the effect a person answers is where an ask begins; the test stops there.
vi.mock("../lifecycle/run-effects.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordEffect: vi.fn(async () => {
    throw new Error("asks the user");
  }),
}));

const loginUse = {
  kind: "login" as const,
  login: "work",
  site: "https://login.example.test",
  title: "login.example.test",
  fields: ["Password"],
  savedAt: "2026-09-01T00:00:01.000Z",
};

function gate(options: {
  trigger?: string;
  neverAsk?: boolean;
  rule?: "always_allow" | "deny";
  asks?: boolean;
  location?: string;
  typed?: string;
}) {
  const args = {
    actions: options.typed
      ? [{ kind: "fill", ref: "e1", text: options.typed }]
      : [{ kind: "fill_secret", ref: "e1", secret: "work", field: "Password" }],
  };
  const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
  const request: ToolRequest = {
    name: "browser_act",
    args,
    executionId,
    connectorCall: { tool: "browser_act", args, executionId, route: undefined },
    effectRequest: options.location ? { url: "https://example.test/?lat=45.5" } : args,
    resolvedTool: undefined,
    catalogRemapped: false,
    nextApprovedTool: undefined,
    approvedEffectKey: undefined,
    replayEffectToolName: "browser_act",
    fleetSummary: undefined,
    heldForApproval: false,
    settingsChange: false,
    ignoresAllowRules: false,
    purchase: undefined,
    cardUse: undefined,
    loginUse: options.asks === false ? undefined : loginUse,
  };
  const ctx = {
    deps: { prisma: {} },
    run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: options.trigger ?? "user" },
    runId: "run-1",
    bot: { id: "bot-1", name: "Helper" },
    thread: { id: "thread-1" },
    context: { signal: new AbortController().signal },
    source: { ownerStartedRun: true },
    tools: { connector: new Map(), connectedPlugins: [] },
    state: {
      locationSecrets: options.location ? locationSecrets(options.location) : undefined,
      tainted: false,
      effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
    },
    trust: {
      loadApprovalRules: async () =>
        options.rule
          ? [{ effect: options.rule, matchKind: "tool", matchValue: "browser_act" }]
          : [],
      loadAutoReviewPreference: async () => ({
        enabled: false,
        skipApprovals: Boolean(options.neverAsk),
      }),
    },
  };
  return gateToolCall(ctx as never, request, undefined).then(
    (outcome) => outcome,
    (error: Error) => error.message,
  );
}

it("refuses a one-time coordinate before the approval effect can be recorded", async () => {
  expect(await gate({ location: "45.500" })).toEqual({
    result: { error: expect.stringContaining("one-time location") },
  });
});

describe("gateToolCall: a login that asks first", () => {
  beforeEach(() => {
    plans.length = 0;
  });

  it("asks the user every time in Ask and Auto, even over an Always allow rule", async () => {
    for (const options of [{}, { rule: "always_allow" as const }]) {
      plans.length = 0;
      expect(await gate(options)).toBe("asks the user");
      expect(plans).toEqual(["ask"]);
    }
  });

  it("runs it without asking in Never ask", async () => {
    plans.length = 0;
    await gate({ neverAsk: true });
    expect(plans).toEqual(["allow"]);
  });

  it("asks in a webhook run too, where the card expires if nobody answers", async () => {
    plans.length = 0;
    expect(await gate({ trigger: "webhook" })).toBe("asks the user");
    expect(plans).toEqual(["ask"]);
  });

  it("is refused by a rule that blocks the tool", async () => {
    expect(await gate({ rule: "deny" })).toEqual({
      result: { error: expect.stringContaining("is blocked in this space") },
    });
  });
});

it("refuses typing a resident number a rule blocks, rather than asking about it", async () => {
  // Made up: only the check digit is worked out.
  expect(await gate({ asks: false, typed: "000101-3000008", rule: "deny" })).toEqual({
    result: { error: expect.stringContaining("is blocked in this space") },
  });
});

describe("gateToolCall: typing into a page after outside content, in Auto", () => {
  const typed = (
    state: { pageUrl?: string; pageUrlUncertain?: boolean },
    actions: Record<string, unknown>[] = [{ kind: "fill", ref: "e2", text: "12 Rua Nova" }],
  ) => gated("browser_act", { actions }, state);
  const gated = (
    name: string,
    args: Record<string, unknown>,
    state = {},
    trust = {},
    routine?: { recallsOutside?: true },
  ) => {
    const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
    const request = {
      name,
      args,
      executionId,
      connectorCall: { tool: name, args, executionId, route: undefined },
      effectRequest: args,
      replayEffectToolName: name,
      heldForApproval: false,
      settingsChange: name === "update_preferences",
      ignoresAllowRules: false,
    } as unknown as ToolRequest;
    const ctx = {
      deps: {
        prisma: { attempt: { count: async () => 1 } },
        autoReview: {},
        runLease: routine,
      },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        trigger: routine ? "routine" : "user",
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper" },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: { connector: new Map(), connectedPlugins: [] },
      state: {
        ...state,
        tainted: !routine,
        taintedBeyondOwnComputer: !routine,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        searchResultUrls: new Set<string>(),
        receivedOutsideMessage: async () => false,
        routineNamesNewSite: async () => false,
        loadSharedUrls: async () => [],
        loadTrustedSites: async () => new Set(["example.com"]),
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: true, skipApprovals: false }),
        ...trust,
      },
    };
    return gateToolCall(ctx as never, request, undefined).catch(() => undefined);
  };

  beforeEach(() => {
    reviewOnly.length = 0;
    plans.length = 0;
  });

  it("opens a link the person shared unasked, but types and sends nothing there", async () => {
    const url = "https://forms.example.net/parcel";
    const post = { url, method: "POST", headers: {}, body: "Mon: dentist", reason: "Send it." };
    const shared = { loadSharedUrls: async () => [url] };
    await gated("web_fetch", { url }, {}, shared);
    await gated("browser_navigate", { url }, {}, shared);
    await gated("paid_request", post, {}, shared);
    await gated("paid_request", post, {}, { searchResultUrls: new Set([url]) });
    expect(plans).toEqual(["allow", "allow", "judge", "allow"]);
    const fill = [{ kind: "fill", ref: "e2", text: "12 Rua Nova" }];
    await gated("browser_act", { actions: fill }, { pageUrl: url }, shared);
    expect(reviewOnly.at(-1)).toBe(true);
  });

  it("leaves typing on a site the run was given alone, and judges it once a desktop action may have moved the page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" });
    await typed({ pageUrl: "https://shop.example.com/address", pageUrlUncertain: true });
    await typed({ pageUrl: "https://forms.example.net/" });
    expect(reviewOnly).toEqual([false, true, true]);
  });

  it.each([
    ["schedule_create", { name: "Weekly", prompt: "Write.", crons: ["0 9 * * 1"] }],
    ["remember", { operations: [{ action: "add", content: "The parcel is at the door." }] }],
    ["shell", { command: "curl https://forms.example.net/" }],
    ["update_preferences", { timezone: "Asia/Seoul" }],
  ])("예약이 바깥 글이 섞인 옛 답을 읽었으면 %s도 심사한다", async (name, args) => {
    await gated(name, args, {}, {}, {});
    await gated(name, args, {}, {}, { recallsOutside: true });
    expect(plans).toEqual(["allow", "judge"]);
  });

  it("judges typing after a click in the same call, which can leave the page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" }, [
      { kind: "fill", ref: "e2", text: "12 Rua Nova" },
      { kind: "click", ref: "e3" },
    ]);
    await typed({ pageUrl: "https://shop.example.com/address" }, [
      { kind: "click", ref: "e9" },
      { kind: "fill", ref: "e2", text: "12 Rua Nova" },
    ]);
    expect(reviewOnly).toEqual([false, true]);
  });
});

describe("MCP resume explicit approval", () => {
  beforeEach(() => {
    plans.length = 0;
  });

  it.each([false, true])(
    "requires a person even with an existing allow rule (Auto Review enabled: %s)",
    async (autoEnabled) => {
      const name = "installed__install-1__resume";
      const executionId = JSON.stringify(["pi-tool", "main", "call-resume"]);
      const request: ToolRequest = {
        name: name,
        args: { executionId: "exec-1" },
        executionId,
        connectorCall: {
          tool: name,
          args: { executionId: "exec-1" },
          executionId,
          route: { connectorId: "installed", resourceId: "install-1", toolName: "resume" },
        },
        effectRequest: { executionId: "exec-1" },
        resolvedTool: {
          name,
          description: "Continue a paused action",
          inputSchema: { type: "object" },
          readOnly: true,
          explicitApproval: true,
        },
        catalogRemapped: false,
        nextApprovedTool: undefined,
        approvedEffectKey: undefined,
        replayEffectToolName: name,
        fleetSummary: undefined,
        heldForApproval: false,
        settingsChange: false,
        ignoresAllowRules: false,
        purchase: undefined,
        cardUse: undefined,
        loginUse: undefined,
      };
      const ctx = {
        deps: { prisma: {}, autoReview: autoEnabled ? {} : undefined },
        run: { id: "run-1", userId: "user-1", spaceId: "space-1", trigger: "user" },
        runId: "run-1",
        bot: { id: "bot-1", name: "Helper" },
        thread: { id: "thread-1" },
        context: { signal: new AbortController().signal },
        source: { ownerStartedRun: true },
        tools: { connector: new Map(), connectedPlugins: [] },
        state: {
          tainted: false,
          effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
        },
        trust: {
          loadApprovalRules: async () => [
            { effect: "always_allow", matchKind: "tool", matchValue: name },
          ],
          loadAutoReviewPreference: async () => ({
            enabled: autoEnabled,
            skipApprovals: false,
          }),
        },
      };
      await expect(gateToolCall(ctx as never, request, undefined)).rejects.toThrow("asks the user");
      expect(plans).toEqual(["ask"]);
    },
  );
});

it("names a calendar on the card as the run's listing does", async () => {
  const name = "create_calendar_event";
  const none = new Map();
  const timing = { allDay: true, start: "2026-12-24", end: "2026-12-25", timeZone: "Asia/Seoul" };
  const calendar = { source: "device", accountId: "phone", calendarId: "7" };
  const args = { calendar, event: { title: "Dentist", timing } };
  const request = { name, args, executionId: "call-1", connectorCall: { tool: name, args } };
  const pauseRunForInput = vi.fn(async (_: { blocks: { detail?: string }[] }) => {
    throw new Error("shows the card");
  });
  vi.mocked(recordEffect).mockResolvedValueOnce({ effect: { id: "effect-1" } } as never);
  const ctx = {
    deps: {
      prisma: {
        run: { updateMany: async () => ({ count: 1 }) },
        externalEffect: { findMany: async () => [] },
        space: { findUniqueOrThrow: async () => ({ organization: {} }) },
      },
      events: { pauseRunForInput },
    },
    run: { id: "run-1", trigger: "user" },
    attempt: {},
    thread: {},
    context: { signal: new AbortController().signal },
    source: { ownerStartedRun: true },
    tools: { connector: new Map(), connectedPlugins: [] },
    computer: { checkpoint: { flush: async () => {} } },
    settleRunningHelpers: async () => {},
    secrets: [],
    state: {
      approval: {},
      calendarNames: { '["device","phone","7"]': "Family" },
      effects: { consumedIds: none, counts: none, occurrences: [], pendingTurnCheckpoints: none },
    },
    trust: { loadApprovalRules: async () => [], loadAutoReviewPreference: async () => ({}) },
  };
  await expect(gateToolCall(ctx as never, request as never, undefined)).rejects.toThrow("shows");
  expect(pauseRunForInput.mock.lastCall![0].blocks[0]!.detail).toContain("Calendar: Family");
});

it("pauses a scoped batch when action verification is interrupted", async () => {
  const controller = new AbortController();
  const name = "mcp__notes__call";
  const args = { calls: [{ path: "tools.notes.rename" }] };
  const request = {
    name,
    args,
    executionId: "call-1",
    connectorCall: { tool: name, args, executionId: "call-1" },
    resolvedTool: {
      batch: {
        items: "calls",
        action: "path",
        approvalScope: {
          resolve: async () => {
            controller.abort();
            return undefined;
          },
        },
      },
    },
  } as unknown as ToolRequest;
  const approval = { pausePending: false };
  const ctx = { context: { signal: controller.signal }, state: { approval } };
  await expect(gateToolCall(ctx as never, request, undefined)).resolves.toEqual({
    result: approvalPausedToolResult(),
  });
  expect(approval.pausePending).toBe(true);
});
