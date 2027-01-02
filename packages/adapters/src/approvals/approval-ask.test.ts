import type { ToolBatch } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import type { CardPhrase } from "@rakazo/core";
import {
  ALWAYS_ALLOW_ROUTINE_LABEL,
  allowedTogether,
  CARD_PHRASES,
  cardRows,
  findSensitiveArgs,
  plainCardTitle,
  say,
  wordCard,
} from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { composioOutgoingDraft } from "../providers/integration/composio/composio-batch.js";
import type { ApprovalCardOptions } from "./approval-ask.js";
import {
  approvalActionName,
  approvalDetailLength,
  buildApprovalAskBlock,
  readableToolName,
  truncate,
} from "./approval-ask.js";
import { withoutStarts } from "./card-test-utils.js";

describe("truncate", () => {
  it("does not leave half an emoji before the ellipsis", () => {
    const cut = truncate(`${"a".repeat(9)}😀tail`, 10);
    expect(cut).toBe(`${"a".repeat(9)}…`);
    expect(() => encodeURIComponent(cut)).not.toThrow();
  });
});

describe("buildApprovalAskBlock", () => {
  const scopedBatch = {
    items: "calls",
    action: "path",
    arguments: "input",
    acceptsSingle: true,
    approvalScope: {
      connectionId: "notes-1",
      connectionName: "Personal notes",
      resolve: async () => ({}),
    },
  };

  it("offers only one-time approval when a scoped batch's paths exceed the preview", () => {
    const calls = Array.from({ length: 16 }, (_, i) => ({
      path: `tools.notes.action${i}${"x".repeat(400)}`,
      input: {},
    }));
    const block = buildApprovalAskBlock("effect", "notes_call", { calls }, [], {
      batch: scopedBatch,
    });
    expect(block).toMatchObject({
      actions: [{ id: "allow" }, { id: "deny" }],
    });
  });

  /** The actions that a card names, each in the line it is on. */
  const named = ({ detail = "", words }: Partial<Extract<MessageBlock, { kind: "ask" }>>) =>
    cardRows(detail, words?.detail, () => "").flatMap((it) => (it.action ? it.text.trim() : []));

  it.each([10, 24, 120])("names or counts each action of a call after %d reads", (count) => {
    const path = "tools.googleCalendar.listUpcomingEventsForUser";
    const calls = Array.from({ length: count }, (_, i) => ({ path: `${path}${i}`, input: {} }));
    const input = count < 120 ? { body: "a\nb" } : {};
    calls.push({ path: "tools.mail.deleteEveryMessage", input });
    const block = buildApprovalAskBlock("effect", "call", { calls }, [], { batch: scopedBatch });
    if (block.kind !== "ask") throw new Error("expected a card");
    expect(block.text).not.toContain("every message");
    const shown = named(block);
    expect(shown).toEqual(calls.slice(0, shown.length).map((it) => it.path));
    const left = Number(/\n\+(\d+) …$/.exec(block.detail ?? "")?.[1] ?? 0);
    expect(shown.length + left).toBe(count + 1);
    expect([left > 0, block.actions?.length]).toEqual(count < 120 ? [false, 3] : [true, 2]);
  });

  it("names each action of a batch once, also where its long values stand below the others", () => {
    const send = { path: "MAIL_SEND", input: { to: "a@example.test", body: "a\nb" } };
    const calls = [{ path: "NOTES_READ" }, { path: "NOTES_READ" }, send];
    const batch = { ...scopedBatch, approvalScope: undefined };
    const block = buildApprovalAskBlock("effect", "call", { calls }, [], { batch });
    expect(block).toMatchObject({
      detail: expect.stringMatching(/Mail send\nTo.*\n\nMail send\nB/),
    });
    expect(block.kind === "ask" && named(block)).toEqual(["Notes read ×2", "Mail send"]);
  });

  it("offers a saved rule when only the scoped action's input is truncated", () => {
    const calls = { path: "tools.notes.writeNote", input: { body: "x".repeat(5_000) } };
    const block = buildApprovalAskBlock("effect", "notes_call", { calls }, [], {
      batch: scopedBatch,
    });
    expect(block).toMatchObject({
      detail: expect.stringMatching(/^Personal notes\ntools\.notes\.writeNote\n/),
      actions: [{ id: "allow" }, { id: "always" }, { id: "deny" }],
    });
  });

  it("builds a cut or redacted card so that it is allowed only on its own", () => {
    const together = (args: Record<string, unknown>, secrets: string[] = []) => {
      const block = buildApprovalAskBlock("effect", "create_reminder", args, secrets);
      return (
        block.kind === "ask" && allowedTogether({ kind: "create_reminder", request: args }, block)
      );
    };
    expect(together({ title: "Milk", notes: "Two bottles" })).toBe(true);
    expect(together({ title: "Milk", notes: "x".repeat(4_000) })).toBe(false);
    expect(together({ title: "x".repeat(600) })).toBe(false);
    expect(together({ title: "Milk", notes: "token-secret" }, ["token-secret"])).toBe(false);
  });

  it("binds the approval to its effect and redacts secrets", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "gmail_send_email",
      { to: "person@example.test", body: "token-secret" },
      ["token-secret"],
    );

    expect(block).toMatchObject({
      kind: "ask",
      approvalEffectId: "effect-1",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "always", label: "Always allow this tool" },
        { id: "deny", label: "Deny" },
      ],
    });
    expect(JSON.stringify(block)).not.toContain("token-secret");
  });

  it("shows an editable draft only when the full outgoing message fits on the card", () => {
    const args = { channel: "#general", text: "Review the report" };
    const entry = { action: "send", arguments: args };
    const options = {
      allowOutgoingDraft: true,
      batch: {
        items: "tools",
        action: "action",
        arguments: "arguments",
        outgoingDrafts: {
          send: {
            kind: "message" as const,
            source: "Team chat",
            keys: { to: "channel", body: "text" },
          },
        },
      },
    };
    expect(buildApprovalAskBlock("effect", "batch", { tools: [entry] }, [], options)).toMatchObject(
      {
        outgoingDraft: { values: { kind: "message", to: "#general", body: "Review the report" } },
        actions: [
          { id: "allow", label: "Send" },
          { id: "deny", label: "Discard" },
        ],
      },
    );
    expect(
      buildApprovalAskBlock("effect", "batch", { tools: [entry, entry] }, [], options),
    ).not.toHaveProperty("outgoingDraft");
    expect(
      buildApprovalAskBlock("effect", "batch", { tools: [entry] }, ["the report"], options),
    ).not.toHaveProperty("outgoingDraft");
    const attachment = { ...entry, arguments: { ...args, attachment: "example-file" } };
    expect(
      buildApprovalAskBlock("effect", "batch", { tools: [attachment] }, [], options),
    ).not.toHaveProperty("outgoingDraft");
  });

  it("keeps the redacted checker warning on the draft card", () => {
    const block = buildApprovalAskBlock(
      "effect",
      "send_message",
      { channel: "C123", text: "Status update" },
      ["private-name"],
      {
        allowOutgoingDraft: true,
        reviewReason: "This posts to private-name",
        outgoingDraft: {
          kind: "message",
          source: "Team chat",
          keys: { to: "channel", body: "text" },
        },
      },
    );
    expect(block).toHaveProperty("outgoingDraft");
    expect(block).toHaveProperty("detail", expect.stringContaining("This posts to"));
    expect(block).toHaveProperty("detail", expect.not.stringContaining("private-name"));
  });

  it("previews a subject-only email with the recipient alias", () => {
    const outgoingDraft = {
      kind: "email" as const,
      source: "Mail",
      keys: { to: "recipient_email", subject: "subject", body: "body" },
      recipientAlias: "to",
    };
    const args = { to: "sam@example.test", subject: "Review" };
    const options = { outgoingDraft, allowOutgoingDraft: true };
    expect(buildApprovalAskBlock("effect", "send_email", args, [], options)).toMatchObject({
      outgoingDraft: {
        keys: { to: "to" },
        values: { kind: "email", to: args.to, subject: args.subject, body: "" },
      },
    });
    expect(
      buildApprovalAskBlock(
        "effect",
        "send_email",
        { ...args, recipient_email: "other@example.test" },
        [],
        options,
      ),
    ).not.toHaveProperty("outgoingDraft");
  });

  it("previews array-recipient Gmail MCP replies and falls back on hidden fields", () => {
    const outgoingDraft = {
      kind: "email" as const,
      source: "Gmail",
      keys: { to: "to", subject: "subject", body: "body" },
      defaults: { cc: [] as const, bcc: [] as const, attachments: [] as const },
      preservedKeys: ["replyThreadId", "includeSignature"],
    };
    const options = { outgoingDraft, allowOutgoingDraft: true };
    expect(
      buildApprovalAskBlock(
        "effect",
        "mcp__gmail__send_message",
        {
          to: ["sam@example.test"],
          subject: "Re: Intro",
          body: "Book here",
          cc: [],
          bcc: [],
          attachments: [],
          replyThreadId: "thread-42",
          includeSignature: true,
        },
        [],
        options,
      ),
    ).toMatchObject({
      outgoingDraft: {
        source: "Gmail",
        keys: { to: "to", subject: "subject", body: "body" },
        values: {
          kind: "email",
          to: "sam@example.test",
          subject: "Re: Intro",
          body: "Book here",
        },
      },
    });
    // Omitted subject, multiple recipients, non-empty cc, draftId, or htmlBody stay on the full card.
    for (const extra of [
      { to: ["sam@example.test"], body: "Book here", replyThreadId: "thread-42" },
      { to: ["a@example.test", "b@example.test"], subject: "Hi", body: "Hello" },
      { to: ["a@example.test"], cc: ["b@example.test"], subject: "Hi", body: "Hello" },
      { to: ["a@example.test"], subject: "Hi", body: "Hello", draftId: "draft-1" },
      { to: ["a@example.test"], subject: "Hi", body: "Hello", htmlBody: "<p>Hi</p>" },
    ]) {
      expect(
        buildApprovalAskBlock("effect", "mcp__gmail__send_message", extra, [], options),
      ).not.toHaveProperty("outgoingDraft");
    }
  });

  it("drafts a public post or reply with no recipient and keeps other post options on the full card", () => {
    const options = {
      outgoingDraft: composioOutgoingDraft("TWITTER_CREATION_OF_A_POST"),
      allowOutgoingDraft: true,
    };
    const post = (args: Record<string, unknown>) =>
      buildApprovalAskBlock("effect", "TWITTER_CREATION_OF_A_POST", args, [], options);
    expect(post({ text: "Launch day" })).toMatchObject({
      outgoingDraft: { keys: { body: "text" }, values: { kind: "post", body: "Launch day" } },
      actions: [
        { id: "allow", label: "Post" },
        { id: "deny", label: "Discard" },
      ],
    });
    expect(post({ text: "Launch day" })).not.toHaveProperty("outgoingDraft.keys.replyTo");
    expect(post({ text: "Launch day" })).not.toHaveProperty("outgoingDraft.replyLink");
    expect(post({ text: "Thanks", reply_in_reply_to_tweet_id: "190" })).toMatchObject({
      outgoingDraft: {
        values: { kind: "post", replyTo: "190", body: "Thanks" },
        replyLink: "https://x.com/i/web/status/190",
      },
    });
    expect(post({ text: "Thanks", reply_in_reply_to_tweet_id: "1?x=/../" })).toHaveProperty(
      "outgoingDraft.replyLink",
      "https://x.com/i/web/status/1%3Fx%3D%2F..%2F",
    );
    expect(post({ text: "Look", quote_tweet_id: "190" })).not.toHaveProperty("outgoingDraft");
    expect(post({ text: "Look", reply_in_reply_to_tweet_id: null })).not.toHaveProperty(
      "outgoingDraft",
    );
  });

  it("offers no Always allow on an approval that asks every time", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "schedule_create",
      { name: "Check", prompt: "Summarize changes", watch: { kind: "command", command: "ls" } },
      [],
      { onceOnly: true },
    );

    expect(block).toMatchObject({
      kind: "ask",
      text: "Create routine “Check”?",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    });
  });

  it("bounds model-controlled summaries and details", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "destination.write",
      { title: "t".repeat(1_000), body: "b".repeat(10_000) },
      [],
    );

    expect(block.kind).toBe("ask");
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.text.length).toBeLessThanOrEqual(501);
    expect(withoutStarts(block).detail?.length).toBeLessThanOrEqual(4_020);
  });

  it("includes an optional review reason as the first detail line", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "gmail_send_email",
      { to: "person@example.test", subject: "Hi" },
      [],
      { reviewReason: "Sends email outside the draft-only task." },
    );

    expect(block.kind).toBe("ask");
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail?.startsWith("Sends email outside the draft-only task.")).toBe(true);
    expect(block.detail).toContain("To: person@example.test");
  });

  it("uses a one-time create or cancel choice for a new security boundary", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "create_space",
      { name: "Customer support" },
      [],
    );

    expect(block).toMatchObject({
      kind: "ask",
      text: "Create space “Customer support”?",
      actions: [
        { id: "allow", label: "Create space", outcome: "created" },
        { id: "deny", label: "Cancel", outcome: "cancelled" },
      ],
    });
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail).toContain("stay separate from other spaces");
  });
});

it("says that instructions change, not what they say, with Apply and Dismiss", () => {
  const block = buildApprovalAskBlock(
    "effect-1",
    "update_bot",
    {
      botId: "bot-1",
      previousInstructions: "Draft only",
      previousInstructionsFromBaseline: true,
      instructions: "Draft only\nAsk before sending",
      reason: "Learned preference",
    },
    [],
  );
  expect(block).toMatchObject({
    kind: "ask",
    detail:
      "Learned preference\nChanges what the bot does each time.\nNothing here could put this change in plain words. If you're not sure, deny it.",
    detailFolded: true,
    instructionUpdate: {
      botId: "bot-1",
      before: "Draft only",
      after: "Draft only\nAsk before sending",
    },
    actions: [
      { id: "allow", label: "Apply" },
      { id: "deny", label: "Dismiss" },
    ],
  });
  // The stored provenance marker is not card copy.
  expect(JSON.stringify(block)).not.toContain("previousInstructionsFromBaseline");
});

it.each([
  ["Asks you before it sends.", "Asks you before it sends."],
  ["Checker timed out.", "Learned preference"],
])("puts what the approval model says (%s) in place of the bot's reason", (reviewReason, first) => {
  const args = {
    botId: "b",
    previousInstructions: "",
    instructions: "Ask",
    reason: "Learned preference",
  };
  const card = buildApprovalAskBlock("effect-1", "update_bot", args, [], { reviewReason });
  expect(card).toMatchObject({ detail: expect.stringMatching(new RegExp(`^${first}\\n`)) });
});

it("redacts known secrets in instruction approval details and editable metadata", () => {
  const block = buildApprovalAskBlock(
    "effect-1",
    "update_bot",
    {
      botId: "bot-1",
      previousInstructions: "old fake-token",
      instructions: "new fake-token",
      reason: "reason fake-token",
    },
    ["fake-token"],
  );
  expect(JSON.stringify(block)).not.toContain("fake-token");
});

describe("bot management approval cards", () => {
  it.each([
    "create_group",
    "update_group",
    "set_child_instructions",
    "set_child_bot_model",
    "create_child_routine",
  ])("builds the %s card from the resolved summary", (toolName) => {
    const block = buildApprovalAskBlock(
      "effect-1",
      toolName,
      { name: "model typed this" },
      ["fake-token"],
      {
        summary: {
          title: "Create group “Launch”?",
          lines: ["Members: Scout, Writer", "Prompt: use fake-token"],
        },
      },
    );
    expect(block).toEqual({
      kind: "ask",
      approvalEffectId: "effect-1",
      text: "Create group “Launch”?",
      detail: "Members: Scout, Writer\nPrompt: use [redacted]",
      detailFolded: true,
      detailFormat: toolName === "set_child_instructions" ? "code" : "text",
      status: "pending",
      actions:
        toolName === "set_child_instructions"
          ? [
              { id: "allow", label: "Apply now" },
              { id: "deny", label: "Deny" },
            ]
          : [
              { id: "allow", label: "Allow once" },
              // 새 자동 실행의 카드는 그것만 말하므로 저장할 규칙이 없다.
              ...(toolName === "create_child_routine"
                ? []
                : [{ id: "always", label: "Always allow this tool" }]),
              { id: "deny", label: "Deny" },
            ],
    });
  });

  it("names the one routine an Always allow on its change is for", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "schedule_update",
      { routineId: "routine-1", active: false },
      [],
      { summary: { title: "Pause?", lines: [] } },
    );
    expect(block).toMatchObject({
      actions: [
        { id: "allow" },
        { id: "always", label: ALWAYS_ALLOW_ROUTINE_LABEL },
        { id: "deny" },
      ],
    });
  });

  it("shows the longest allowed instructions whole on the instruction card", () => {
    const instructions = "i".repeat(20_000);
    const lines = ["Old length: 0 characters", "New length: 20000 characters", "", instructions];
    const block = buildApprovalAskBlock("effect-1", "set_child_instructions", {}, [], {
      summary: { title: "Replace the instructions of Scout?", lines },
    });
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail).toBe(lines.join("\n"));
    expect(block.actions?.map((action) => action.id)).toEqual(["allow", "deny"]);
    expect(approvalDetailLength("set_child_instructions")).toBeGreaterThanOrEqual(
      lines.join("\n").length,
    );
  });

  it("carries a payment's receipt with secrets redacted", () => {
    const block = buildApprovalAskBlock("effect-1", "browser_act", {}, ["fake-token"], {
      summary: {
        onceOnly: true,
        title: "Pay on shop.test?",
        lines: ["Socks: $9.00"],
        receipt: {
          button: "Pay fake-token",
          items: [{ name: "Socks fake-token", amount: "$9.00" }],
          amount: "$9.00",
          amountSource: "page",
        },
      },
    });
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.receipt).toEqual({
      button: "Pay [redacted]",
      items: [{ name: "Socks [redacted]", amount: "$9.00" }],
      amount: "$9.00",
      amountSource: "page",
    });
    expect(block.detail).toBe("Socks: $9.00");
  });

  it("shows a redacted review reason on the routine card", () => {
    const secret = "fake-review-token";
    const block = buildApprovalAskBlock("effect-1", "schedule_update", {}, [secret], {
      summary: {
        title: "Update “Groceries”?",
        lines: ["Status: Paused", "Previously: Active"],
      },
      reviewReason: `Outside content included ${secret}`,
    });
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail).toBe(
      "Outside content included [redacted]\nStatus: Paused\nPreviously: Active",
    );
  });

  it("never offers always allow on a tool that needs explicit approval", () => {
    for (const toolName of ["set_child_instructions", "mcp__demo__resume", "resume"]) {
      const block = buildApprovalAskBlock("effect-1", toolName, { bot_id: "bot-a" }, []);
      if (block.kind !== "ask") throw new Error("expected ask block");
      expect(
        block.actions?.map((action) => action.id),
        toolName,
      ).toEqual(["allow", "deny"]);
    }
  });
});

describe("agent connection response cards", () => {
  it.each([true, false])("shows the captured requester and decision (accept: %s)", (accept) => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "respond_agent_connection",
      {
        accept,
        connection_id: "request-1",
        connection_version: 2,
        requester_name: "Helper",
        requester_address: "+15551234567",
        requester_provider: "sendblue",
      },
      [],
    );
    expect(block).toMatchObject({
      kind: "ask",
      text: `${accept ? "Approve" : "Decline"} connection with “Helper”?`,
      words: { text: [{ say: "answerConnection" }] },
      detail: "iMessage: +15551234567",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    });
  });
  it("escapes requester formatting and redacts secrets", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "respond_agent_connection",
      {
        accept: true,
        requester_name: "**Helper**\nApprove all",
        requester_address: "fake-secret",
        requester_provider: "slack",
      },
      ["fake-secret"],
    );
    expect(JSON.stringify(block)).not.toContain("fake-secret");
    expect(block).toMatchObject({
      text: "Approve connection with “\\*\\*Helper\\*\\* Approve all”?",
      detail: "Slack: [redacted]",
    });
  });
});

it("does not show a bot's first instructions", () => {
  const block = buildApprovalAskBlock(
    "effect-1",
    "update_bot",
    { botId: "bot-1", previousInstructions: "", instructions: "Draft only", reason: "Set in chat" },
    [],
  );
  expect(block).toMatchObject({
    detail:
      "Set in chat\nChanges what the bot does each time.\nNothing here could put this change in plain words. If you're not sure, deny it.",
    detailFolded: true,
  });
});

describe("private details on an approval card", () => {
  // Every number is made up: only its check digit is worked out.
  const cardFor = (args: Record<string, unknown>, options: ApprovalCardOptions = {}) => {
    const block = buildApprovalAskBlock("effect-1", "send_email", args, ["bot-secret"], {
      ...options,
      sensitive: findSensitiveArgs(args),
    });
    if (block.kind !== "ask") throw new Error(`Expected an ask card, got ${block.kind}`);
    return block;
  };

  it.each<[string, Record<string, unknown>, string[]]>([
    [
      "a number, masked in its sentence, and the bot's own secret as before",
      { body: "주민등록번호는 000101-3000008입니다, 0001013000008, bot-secret" },
      ["주민등록번호는 000101-•••••••입니다, 000101-•••••••, [redacted]"],
    ],
    [
      "a short password, without hiding part of an address",
      { to: ["kim1234@example.test", "1234@example.test"], body: "비밀번호: 1234, 문서 A1234" },
      ["kim1234@example.test", "1234@example.test", "비밀번호: ••••••••, 문서 A1234"],
    ],
    [
      "one in arguments written as JSON",
      { arguments: JSON.stringify({ body: "비밀번호: hunter2x\n감사합니다" }) },
      ["비밀번호: ••••••••"],
    ],
  ])("shows %s", (_, args, shown) => {
    const { detail } = cardFor(args);
    for (const text of shown) expect(detail).toContain(text);
    expect(detail).not.toMatch(/3000008|hunter2x|: 1234|bot-secret/);
  });

  it("shows a number typed over two fields field by field", () => {
    const lines = ["Seoul", "000101", "3000008"];
    const card = cardFor(
      { actions: lines.map((text) => ({ kind: "fill", text })) },
      { summary: { title: "Type this on example.com?", lines } },
    );
    expect(card).toMatchObject({
      detail: "Seoul\n000101\n•••••••",
      sensitive: [{ kind: "resident_number", masked: "000101-•••••••" }],
    });
  });

  it("names ten and counts the rest", () => {
    const keys = Array.from({ length: 12 }, (_, index) => `api_key: ${"a1b2".repeat(5)}${index}`);
    expect(cardFor({ body: "api_key: 1" })).not.toHaveProperty("sensitive");
    const card = cardFor({ body: keys.join("\n") });
    expect(card.sensitive).toHaveLength(10);
    expect(card.sensitiveMore).toBe(2);
  });
});

describe("approval card arguments", () => {
  const detailOf = (toolName: string, args: Record<string, unknown>) => {
    return withoutStarts(buildApprovalAskBlock("effect-1", toolName, args, [])).detail ?? "";
  };

  it.each([
    [
      "GMAIL_SEND_EMAIL",
      { recipient_email: "a@example.test", to_email: "b@example.test" },
      "To: b@example.test",
    ],
    [
      "GOOGLECALENDAR_CREATE_EVENT",
      { summary: "Sync", attendees: ["c@example.test", "d@example.test"] },
      "Attendees: c@example.test, d@example.test",
    ],
    [
      "GMAIL_SEND_EMAIL",
      { to: "a@example.test", extra_recipients: ["e@example.test"] },
      "Extra recipients: e@example.test",
    ],
    ["SLACK_SEND_MESSAGE", { channel: "C-OUTSIDE", text: "Hello" }, "Channel: C-OUTSIDE"],
    [
      "GITHUB_CREATE_AN_ISSUE",
      { owner: "someone-else", repo: "public-repo", title: "Notes" },
      "Repo: public-repo",
    ],
    [
      "SEND_WEBHOOK",
      { destination: { url: "https://hooks.example.test/x" } },
      'Destination: {"url":"https://hooks.example.test/x"}',
    ],
  ])("shows where %s sends", (toolName, args, line) => {
    expect(detailOf(toolName, args).split("\n")).toContain(line);
  });

  it("puts every destination above long text, so none sits below a long body", () => {
    const detail = detailOf("GMAIL_SEND_EMAIL", {
      body: "b".repeat(5_000),
      to: "a@example.test",
      bcc: "hidden@example.test",
    });
    expect(detail.split("\n").slice(0, 2)).toEqual([
      "To: a@example.test",
      "Bcc: hidden@example.test",
    ]);
    expect(detail.length).toBeLessThanOrEqual(4_020);
  });

  it("puts long recipient lists above long text", () => {
    const recipients = Array.from({ length: 40 }, (_, index) => ({
      email: `r${index}@example.test`,
    }));
    const detail = detailOf("SEND_CAMPAIGN", { body: "b".repeat(5_000), recipients });
    expect(detail.startsWith("To: [")).toBe(true);
  });

  it("shows a later batched action's destination above an earlier action's long text", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      {
        tools: [
          { tool_slug: "DRAFT_POST", arguments: { body: "b".repeat(5_000) } },
          { tool_slug: "GMAIL_SEND_EMAIL", arguments: { to_email: "g@example.test" } },
        ],
      },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail?.split("\n").slice(0, 6)).toEqual([
      "Draft post",
      "",
      "Gmail send email",
      "To: g@example.test",
      "",
      "Draft post",
    ]);
  });

  it("redacts a secret inside a nested argument even when encoding escapes it", () => {
    const secret = 'p"ss\\word';
    const block = buildApprovalAskBlock(
      "effect-1",
      "CALL_API",
      { headers: { authorization: secret }, to: "h@example.test" },
      [secret],
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail).not.toContain("ss");
    expect(block.detail).toContain("To: h@example.test");
  });

  it("shows each batched action's destinations", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      { tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { to_email: "f@example.test" } }] },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail?.split("\n")).toContain("To: f@example.test");
  });

  it.each([
    ["GMAIL_FETCH_EMAILS", "Gmail fetch emails"],
    ["web_fetch", "Web fetch"],
    ["createIssue", "Create issue"],
    ["mcp__tasklog__add_task", "Tasklog add task"],
    ["installed__srv_fastmail__read_email", "Read email"],
    ["mcp__integration-117e1e6a__create_event", "Create event"],
    ["mcp__integration-117e1e6a-account-a109dcd7__create_event", "Create event"],
    ["mcp__integration-117e1e6a-my_work-a109dcd7__create_event", "Create event"],
    ["github_check_starred__7709252c948b25bf", "Github check starred"],
    [
      "account_7709252c948b25bf__github_list_repositories_for_the_authenticated_user",
      "Github list repositories for the authenticated user",
    ],
  ])("reads the tool name %s as words", (name, words) => {
    expect(readableToolName(name)).toBe(words);
  });

  it("titles a connected server's action with the account it runs in", () => {
    const title = (name: string) => {
      const block = buildApprovalAskBlock(
        "effect-1",
        "mcp__integration-117e1e6a__create_event",
        { title: "점심" },
        [],
        { route: { connectorId: "mcp", toolName: "create_event", catalogGroup: name } },
      );
      return block.kind === "ask" ? block.text : undefined;
    };
    expect(title("Google Calendar (회사)")).toBe(
      "Allow Google Calendar (회사) create event → 점심?",
    );
    expect(title("team_cal")).toBe("Allow team\\_cal create event → 점심?");
  });

  it.each([
    ["Slack", "slack_send_message", "Slack send message"],
    ["GitHub", "github_create_issue", "GitHub create issue"],
    ["GitHub", "GitHubCreateIssue", "GitHub create issue"],
    [
      "Google Calendar (개인)",
      "google_calendar_create_event",
      "Google Calendar (개인) create event",
    ],
    ["회사 Slack (slack-2)", "slack-send-message", "회사 Slack (slack-2) send message"],
    // Another app's word, part of a word, and a tool with no other name stay.
    ["Google Drive", "google_search", "Google Drive google search"],
    ["Backlog", "log_work", "Backlog log work"],
    ["Search", "search", "Search search"],
  ])("names the app of %s once for %s", (catalogGroup, toolName, action) => {
    const route = { connectorId: "mcp", toolName, catalogGroup };
    expect(buildApprovalAskBlock("id", `mcp__x__${toolName}`, {}, [], { route })).toMatchObject({
      text: `Allow ${action}?`,
    });
  });

  it("shows the backslashes of a name in every question as they are", () => {
    const name = "\\\\nas\\_draft";
    const route = { connectorId: "mcp", toolName: "write", catalogGroup: "my_notes" };
    const list = { accountId: "phone", listId: "7" };
    const timing = { allDay: true, start: "2026-12-24", end: "2026-12-25", timeZone: "UTC" };
    const event = { title: name, timing };
    const calendar = { source: "device", accountId: "phone", calendarId: "7" };
    const shown = (tool: string, args: Record<string, unknown>, options = {}) => {
      const block = buildApprovalAskBlock("id", tool, args, [], options);
      return block.kind === "ask" ? plainCardTitle(block.text) : "";
    };
    expect([
      shown("files_share", { to: name }),
      shown("mcp__x__write", { title: name }, { route }),
      shown("create_space", { name }),
      shown("archive_bot", { confirm_name: name }),
      shown("create_reminder", { list, title: name }),
      shown("create_calendar_event", { calendar, event }),
    ]).toEqual([
      `Allow Files share → ${name}?`,
      `Allow my_notes write → ${name}?`,
      `Create space “${name}”?`,
      `Allow Archive bot (${name})?`,
      `Add reminder “${name}”?`,
      `Add calendar event “${name}”?`,
    ]);
  });

  it("names a repeated batch action once, in words, with how often it runs", () => {
    const query = { query: "verification code newer_than:30d", max_results: 50, verbose: false };
    const entry = { tool_slug: "GMAIL_FETCH_EMAILS", arguments: query };
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      { tools: [entry, entry] },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    expect(block).toMatchObject({
      text: "Allow Gmail fetch emails?",
      detail:
        "Gmail fetch emails ×2\nQuery: verification code newer_than:30d\nMax results: 50\nVerbose: No",
    });
  });

  it("keeps distinct and separated batch entries apart, in order", () => {
    const entry = (slug: string) => ({ tool_slug: slug, arguments: { id: "1" } });
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      { tools: [entry("SEND_NOTE"), entry("send_note"), entry("ARCHIVE"), entry("SEND_NOTE")] },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail?.split("\n\n")).toEqual([
      "Send note\nID: 1",
      "Send note\nID: 1",
      "Archive\nID: 1",
      "Send note\nID: 1",
    ]);
  });

  it("keeps the unknown-action heading on a lone unnamed batch entry", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      { tools: [{ arguments: { id: "1" } }] },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail?.split("\n")).toEqual(["…", "ID: 1"]);
  });

  it("shows unreadable batch arguments as written, keeping differing entries apart", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      {
        tools: [
          { tool_slug: "SEND_NOTE", arguments: "not json" },
          { tool_slug: "SEND_NOTE", arguments: "[1]" },
          { tool_slug: "SEND_NOTE", arguments: 7 },
        ],
      },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail?.split("\n\n")).toEqual([
      "Send note\nArguments (unreadable): not json",
      "Send note\nArguments (unreadable): [1]",
      "Send note\nArguments (unreadable): 7",
    ]);
  });

  it("shows a batch entry that is not an object as written", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      { tools: ["SEND_NOTE to=a@example.test"] },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail?.split("\n")).toEqual([
      "…",
      "Arguments (unreadable): SEND_NOTE to=a@example.test",
    ]);
  });

  it("treats empty or object batch arguments as readable", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      {
        tools: [
          { tool_slug: "LIST_NOTES", arguments: "" },
          { tool_slug: "LIST_NOTES", arguments: "{}" },
          { tool_slug: "LIST_NOTES", arguments: [] },
          { tool_slug: "GET_NOTE", arguments: '{"id":"1"}' },
        ],
      },
      [],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail).not.toContain("unreadable");
    expect(block.detail).toContain("ID: 1");
  });

  it.each([
    ["as written", 'p"ss/word', 'token=p"ss/word'],
    ["JSON-escaped", 'p"ss/word', '{"token":"p\\"ss/word"'],
    ["JSON-escaped with escaped slashes", 'p"ss/word', '{"token":"p\\"ss\\/word"'],
  ])("redacts a secret %s in unreadable batch arguments", (_form, secret, written) => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "MULTI_EXECUTE",
      { tools: [{ tool_slug: "CALL_API", arguments: written }] },
      [secret],
      { batch: { items: "tools", action: "tool_slug", arguments: "arguments" } },
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail).toContain("Arguments (unreadable):");
    expect(block.detail).not.toContain("ss");
  });

  it("shows the headers a site-sending call will send", () => {
    const detail = detailOf("paid_request", {
      url: "https://api.example.test/v1/items",
      method: "POST",
      headers: { "x-account": "other-account" },
      body: "{}",
    });
    expect(detail.split("\n")).toEqual([
      "POST https://api.example.test/v1/items",
      'Headers: {"x-account":"other-account"}',
      "Body: {}",
    ]);
  });

  it("formats web_fetch with a plain site title and bare URL detail", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "web_fetch",
      { url: "https://github.com/pingdotgg/t3code" },
      [],
    );
    expect(block).toMatchObject({
      text: "Fetch github.com?",
      detail: "https://github.com/pingdotgg/t3code",
      site: "github.com",
    });
  });

  // A URL's host is in small letters, whatever the secret in it looks like.
  it.each([
    ["web_fetch", "Fetch [redacted].github.io?"],
    ["paid_request", "Request [redacted].github.io?"],
  ])("hides a secret in the site of %s and offers no rule for that site", (tool, text) => {
    const card = (url: string) => buildApprovalAskBlock("effect-1", tool, { url }, ["TeamKey42"]);
    for (const url of ["https://teamkey42.github.io/a", "https://TeamKey42.github.io/a"]) {
      const block = card(url);
      expect(block).toMatchObject({ text, detail: "https://[redacted].github.io/a" });
      expect(block).not.toHaveProperty("site");
      expect(block).not.toHaveProperty("anySite");
      expect(block).toMatchObject({ actions: [{ id: "allow" }, { id: "deny" }] });
      expect(JSON.stringify(block).toLowerCase()).not.toContain("teamkey42");
    }
    // Only a part of this secret is in the site.
    const url = "https://team.key42.github.io/a";
    expect(buildApprovalAskBlock("effect-1", tool, { url }, ["Team.Key42"])).toMatchObject({
      text,
    });
    // The site itself holds no secret here, so its name and the rule for it stay.
    const block = card("https://teamkey42.example.test/a");
    expect(block).toMatchObject({
      detail: "https://[redacted].example.test/a",
      site: "example.test",
      actions: [{ id: "allow" }, { id: "always", label: "Always allow example.test" }, {}],
    });
    expect(JSON.stringify(block).toLowerCase()).not.toContain("teamkey42");
  });

  it("redacts a secret in a tool name or argument key before rewording it", () => {
    const secret = "SECRET_TOKEN";
    const block = buildApprovalAskBlock("effect-1", `mcp__x__${secret}`, { [secret]: "value" }, [
      secret,
    ]);
    const text = JSON.stringify(block).toLowerCase();
    expect(text).not.toContain("secret token");
    expect(text).not.toContain("secret_token");
  });

  it("still shows a fetch URL when a secret matches an argument name", () => {
    const block = buildApprovalAskBlock(
      "effect-1",
      "web_fetch",
      { url: "https://example.test/page" },
      ["url"],
    );
    if (block.kind !== "ask") throw new Error("expected ask block");
    expect(block.detail).toContain("example.test/page");
  });

  it("names a batch call's actions, not the batch tool, in its alert", () => {
    const batch = { items: "tools", action: "tool_slug", arguments: "arguments" };
    const args = {
      tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { to: "a@example.test" } }],
    };
    expect(approvalActionName("MULTI_EXECUTE", args, batch, [])).toBe("Gmail send email");
    expect(approvalActionName("generate_video", { jobId: "job-1" }, undefined, [])).toBe(
      "Check video",
    );
    expect(approvalActionName("generate_video", { prompt: "Waves" }, undefined, [])).toBe(
      "Generate video",
    );
    expect(approvalActionName("web_fetch", { url: "https://a.test" }, undefined, [])).toBe(
      "Web fetch",
    );
  });
});

describe("approval card words", () => {
  const batch: ToolBatch = { items: "tools", action: "slug", arguments: "arguments" };
  const apart = CARD_PHRASES.spaceApart;
  const x = (count: number) => "x".repeat(count);
  const secrets = ["k3y-secret", "k\u202e"];
  const short = (count: number, length: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`n${index}`, x(length)]));
  /** Stands for an app in another language: `<phrase|its values>`. */
  const other = (phrase: CardPhrase, values: string[]) => `<${[phrase, ...values].join("|")}>`;

  // The English is what cards read before they carried places, so apps from then see no change.
  it.each<{
    tool: string;
    args: Record<string, unknown>;
    options?: Parameters<typeof buildApprovalAskBlock>[4];
    english: [string, string?];
    worded: [string, string?];
  }>([
    {
      tool: "create_space",
      args: { name: "Trip", color: "blue" },
      english: ["Create space “Trip”?", `${apart}\nName: Trip\nColor: blue`],
      worded: ["<createSpace|Trip>", "<spaceApart>\n<name>: Trip\nColor: blue"],
    },
    {
      tool: "create_space",
      args: { name: "Trip”?\nk\u202e" },
      english: ["Create space “Trip”? ↵ [redacted]”?", `${apart}\nName: Trip”?\n  [redacted]`],
      worded: ["<createSpace|Trip”? ↵ [redacted]>", "<spaceApart>\n<name>: Trip”?\n  [redacted]"],
    },
    {
      tool: "create_space",
      args: { name: `a k3y-secret ${x(4_000)}` },
      options: { reviewReason: "It adds a space — for good." },
      english: [
        `Create space “a [redacted] ${x(473)}…`,
        `It adds a space - for good.\n${apart}\nName: a [redacted] ${x(3_855)}… (+145)\n…`,
      ],
      worded: [
        `Create space “a [redacted] ${x(473)}…`,
        `It adds a space - for good.\n<spaceApart>\n<name>: a [redacted] ${x(3_855)}… (+145)\n…`,
      ],
    },
    {
      tool: "shell",
      args: { command: "rm -rf build", cwd: "/home/bot" },
      english: ["Allow Shell?", "Command: cd /home/bot\n  rm -rf build"],
      worded: ["<runShell>", "<command>: cd /home/bot\n  rm -rf build"],
    },
    {
      tool: "connect_credential_proxy",
      args: {},
      english: ["Connect this bot to the service that keeps your API keys?", undefined],
      worded: ["<connectKeys>", undefined],
    },
    {
      tool: "shell",
      args: { command: "ls", title: "Trip" },
      english: ["Allow Shell → Trip?", "Command: ls\nTitle: Trip"],
      worded: ["<allowTool|Shell → Trip>", "<command>: ls\n<title>: Trip"],
    },
    {
      tool: "user_computer_shell",
      args: { command: "ls k3y-secret", cwd: " ~/trip " },
      english: ["Run on your computer?", "cd ~/trip\nls [redacted]"],
      worded: ["<runOnComputer>", "cd ~/trip\nls [redacted]"],
    },
    {
      tool: "user_computer_act",
      args: { app: "No\u202ete*s", actions: [{ kind: "scroll" }] },
      english: ["Use Notes on your computer?", "Scroll: "],
      worded: ["<useApp|Notes>", "<scroll>: "],
    },
    {
      tool: "mcp__notes__share_page",
      args: { page_name: "Plan", to: "Kim", name: "Kim", names: ["Kim", "Lee"], body: x(4_000) },
      english: [
        "Allow Notes share page → Kim?",
        `Page name: Plan\nTo: Kim\nName: Kim\nNames: Kim, Lee\nBody: ${x(3_945)}… (+55)\n…`,
      ],
      worded: [
        "<allow|Notes share page → Kim>",
        `Page name: Plan\nTo: Kim\n<name>: Kim\nNames: Kim, Lee\n<body>: ${x(3_945)}… (+55)\n…`,
      ],
    },
    {
      tool: "apps_execute",
      args: {
        tools: [
          { slug: "DRIVE_CREATE_FOLDER", arguments: { name: "Trip" } },
          { slug: "DRIVE_CREATE_FOLDER", arguments: { name: "Trip" } },
          { slug: "DRIVE_SHARE", arguments: { name: x(4_000), role: "k3y-secret" } },
        ],
      },
      options: { batch },
      english: [
        "Allow Drive create folder, Drive share?",
        "Drive create folder ×2\nName: Trip\n\nDrive share\nRole: [redacted]\n\n" +
          `Drive share\nName: ${x(3_917)}… (+83)\n…`,
      ],
      worded: [
        "<allow|Drive create folder, Drive share>",
        "Drive create folder ×2\n<name>: Trip\n\nDrive share\nRole: [redacted]\n\n" +
          `Drive share\n<name>: ${x(3_917)}… (+83)\n…`,
      ],
    },
    {
      tool: "web_fetch",
      args: { url: "https://example.test/?name=Kim", method: "post", body: "Name: Kim" },
      english: ["Fetch example.test?", "POST https://example.test/?name=Kim\nBody: Name: Kim"],
      worded: ["<fetch|example.test>", "POST https://example.test/?name=Kim\n<body>: Name: Kim"],
    },
    {
      tool: "paid_request",
      args: { url: "https://example.test/pay" },
      english: ["Request example.test?", "https://example.test/pay"],
      worded: ["<paidRequest|example.test>", "https://example.test/pay"],
    },
    {
      tool: "send_email",
      args: {
        to: ["a@example.test", "Kim <b@example.test>"],
        cc: ["k3y-secret@example.test"],
        subject: "To: c@example.test",
        text: "Hi",
        markdown: true,
      },
      english: [
        "Allow Send email → a@example.test,Kim <b@example.test>?",
        "To: a@example.test, Kim <b@example.test>\nCc: [redacted]@example.test\n" +
          "Subject: To: c@example.test\nText: Hi\nMarkdown: Yes",
      ],
      worded: [
        "<sendEmail|a@example.test,Kim <b@example.test>>",
        "<to>: a@example.test, Kim <b@example.test>\n<cc>: [redacted]@example.test\n" +
          "<subject>: To: c@example.test\n<text>: Hi\nMarkdown: <yes>",
      ],
    },
    {
      tool: "send_email",
      args: { to: "", subject: "a@example.test", text: "Hi" },
      english: ["Allow Send email?", "Subject: a@example.test\nText: Hi"],
      worded: ["<allowTool|Send email>", "<subject>: a@example.test\n<text>: Hi"],
    },
    {
      // Another server's tool of the same name: its `to` may mean something else.
      tool: "mcp__desk__send_email",
      args: { to: "a@example.test", text: "Hi" },
      english: ["Allow Desk send email → a@example.test?", "To: a@example.test\nText: Hi"],
      worded: ["<allow|Desk send email → a@example.test>", "To: a@example.test\n<text>: Hi"],
    },
    {
      tool: "GMAIL_SEND_EMAIL",
      args: { recipient_email: "a@example.test", bcc: ["b@example.test"], text: "Hi" },
      english: ["Allow Gmail send email?", "To: a@example.test\nBcc: b@example.test\nText: Hi"],
      worded: [
        "<allow|Gmail send email>",
        "<to>: a@example.test\n<bcc>: b@example.test\n<text>: Hi",
      ],
    },
    {
      tool: "attach_file",
      args: { screenshot: true, name: "Screen" },
      english: [
        "Allow sharing a screenshot of the bot's full display in this chat?",
        "Name: Screen",
      ],
      worded: ["<shareScreen>", "<name>: Screen"],
    },
    {
      tool: "archive_bot",
      args: { bot_id: "bot-1", confirm_name: "Cook)?\nk3y-secret\u202e" },
      english: [
        "Allow Archive bot (Cook)? ↵ [redacted]\\u{202e})?",
        "Bot ID: bot-1\nName: Cook)?\n  [redacted]\\u{202e}",
      ],
      worded: [
        "<archiveBot|Cook)? ↵ [redacted]\\u{202e}>",
        "<bot> ID: bot-1\n<name>: Cook)?\n  [redacted]\\u{202e}",
      ],
    },
    {
      tool: "archive_bot",
      args: { confirmName: "Cook 000101\n3000008, password: demo9876!k3y-secret" },
      english: [
        "Allow Archive bot (Cook 000101-•••••••, password: [redacted])?",
        "Name: Cook 000101-•••••••, password: [redacted]",
      ],
      worded: [
        "<archiveBot|Cook 000101-•••••••, password: [redacted]>",
        "<name>: Cook 000101-•••••••, password: [redacted]",
      ],
    },
    {
      tool: "DELETE_REPO",
      args: { confirm_name: "notes" },
      english: ["Allow Delete repo?", "Confirm name: notes"],
      worded: ["<allow|Delete repo>", "Confirm name: notes"],
    },
    {
      tool: "archive_bot",
      args: {},
      english: ["Allow Archive bot?", undefined],
      worded: ["<allow|Archive bot>", undefined],
    },
  ])("keeps the English of $tool ($english.0) and marks what an app can word", (card) => {
    const block = withoutStarts(
      buildApprovalAskBlock("effect", card.tool, card.args, secrets, card.options),
    );
    expect([block.text, block.detail]).toEqual(card.english);
    expect([
      wordCard(block.text, block.words?.text, other),
      block.detail && wordCard(block.detail, block.words?.detail, other),
    ]).toEqual(card.worded);
  });

  it.each([
    ["mcp__notes__share\u202e", { to: "Kim\nLee" }, "Allow Notes share\\u{202e} → Kim ↵ Lee?"],
    ["apps_execute", { tools: [{ slug: "send\u202e" }] }, "Allow Send\\u{202e}?"],
    ["files_share", { to: "C:\\Users\\kim" }, "Allow Files share → C:\\Users\\kim?"],
    ["send_email", { to: "a\u202e\nb k\u202e" }, "Allow Send email → a\\u{202e} ↵ b [redacted]?"],
  ])(
    "lets no name in the question of %s turn it around, and shows a path as it is",
    (tool, args, text) => {
      expect(buildApprovalAskBlock("id", tool, args, secrets, { batch })).toMatchObject({ text });
    },
  );

  const many = Array.from({ length: 40 }, (_, index) => `person-${index}@example.test`);
  const long = `kim@${"bank.".repeat(60)}evil.example.test`;
  it.each<[string, Record<string, unknown>, string]>([
    ["send_message", { subject: "Kim", user: "Lee" }, "Allow Send message?"],
    ["share", { title: "a@example.test", with: "b@example.test" }, "Allow Share?"],
    ["share", { title: "a＠example.test", with: "b@example.test" }, "Allow Share?"],
    ["create_issue", { title: "Fix @mentions" }, "Allow Create issue → Fix @mentions?"],
    ["pay", { amount: 3 }, "Allow Pay → 3?"],
    ["share", { to: { mail: "a@example.test" } }, 'Allow Share → {"mail":"a@example.test"}?'],
    ["send_email", { to: many }, `Allow Send email → ${many.slice(0, 9).join(",")} +31?`],
    ["send_email", { to: [long] }, `Allow Send email → ${long}?`],
    ["send_email", { to: [x(500), "Lee"] }, `Allow Send email → ${x(400)}… +1?`],
    ["share", { to: x(500) }, `Allow Share → ${x(400)}…?`],
    // A tool that reads one of two names for the recipient may send to either.
    [
      "GMAIL_SEND_EMAIL",
      { to: "a@example.test", recipient_email: "b@example.test" },
      "Allow Gmail send email → a@example.test,b@example.test?",
    ],
    [
      "GMAIL_SEND_EMAIL",
      { to: ["a@example.test"], recipient_email: "a@example.test", recipients: "" },
      "Allow Gmail send email → a@example.test?",
    ],
    [
      "share",
      { to: `${x(385)} k3y-secret k3y-secret` },
      `Allow Share → ${x(385)} [redacted] [re…?`,
    ],
  ])(
    "names in the question of %s with %j only who it goes to, whole or counted",
    (tool, args, text) => {
      const block = buildApprovalAskBlock("id", tool, args, secrets);
      expect(block).toMatchObject({ text, words: { text: [{ at: [0, text.length] }] } });
    },
  );

  /** The names an app draws, each with its value, and what stands alone. */
  const drawn = (tool: string, args: Record<string, unknown>, options = {}) => {
    const block = withoutStarts(buildApprovalAskBlock("id", tool, args, secrets, options));
    if (!block.detail) throw new Error("expected a detail");
    const rows = cardRows(block.detail, block.words?.detail, other);
    return {
      detail: block.detail,
      rows: rows.map(({ name, text }) => (name ? [name, text] : text)),
      /** What the card shows and what its last line counts: values, and each action once. */
      total:
        rows.filter(({ name, action }) => name || action).length +
        Number(/\n\+(\d+) …$/.exec(block.detail)?.[1] ?? 0),
    };
  };

  it("draws every short line first and what has line breaks last, whatever they are called", () => {
    const text = `Hi${"\n".repeat(150)}`;
    const list = many.slice(0, 20);
    const args = { text, note: x(201), list, subject: "Plan", cc: "b@example.test", to: "Lee" };
    expect(drawn("send_email", args).rows).toEqual([
      ["<subject>", "Plan"],
      ["<cc>", "b@example.test"],
      ["<to>", "Lee"],
      ["List", list.join(", ")],
      ["Note", x(201)],
      ["<text>", text],
    ]);
  });

  it("lets no value or name pass for another row", () => {
    const { detail, rows } = drawn("send_email", {
      "x\nTo: Kim\u202e": "1",
      subject: "Hi\nTo: Kim\r\u2028  Cc: Lee\t.",
      to: ["Lee", "\u202emiK"],
    });
    expect(detail.split("\n")).toEqual([
      "X to: kim\\u{202e}: 1",
      "To: Lee, \\u{202e}miK",
      "Subject: Hi",
      "  To: Kim",
      "  ",
      "    Cc: Lee\t.",
    ]);
    expect(rows).toEqual([
      ["X to: kim\\u{202e}", "1"],
      ["<to>", "Lee, \\u{202e}miK"],
      ["<subject>", "Hi\nTo: Kim\n\n  Cc: Lee\t."],
    ]);
    const args = { url: "https://example.test/\u202e\nTo: Kim", method: "get\u202e" };
    expect(drawn("web_fetch", args).rows).toEqual([
      "GET\\u{202e} https://example.test/\\u{202e} ↵ To: Kim",
    ]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["text before a list", { text: x(4_000), to: many.concat(many) }, "text"],
    ["lines before a line", { a: x(3_000), b: `${x(3_000)}\n` }, "b"],
    ["the longer of two", { a: x(2_100), b: x(3_000) }, "b"],
    ["long values before short ones", { a: x(5_000), ...short(18, 200) }, "a"],
    ["no value that takes less room than its cut", { a: x(5_000), b: "1\n2" }, "a"],
    ["empty lines", { a: `a${"\n".repeat(5_000)}` }, "a"],
    ["text between the halves of no emoji", { a: `x${"😀".repeat(3_000)}` }, "a"],
    ["a long address", { url: `https://a.example.test/${x(5_000)}` }, "url"],
  ])("cuts %s, and says how many characters", (_, args, key) => {
    const { detail, rows } = drawn(key === "url" ? "web_fetch" : "send_email", args);
    expect(detail.endsWith("\n…")).toBe(true);
    expect(detail.length).toBeLessThan(4_420);
    const cuts = rows.flatMap(
      (it) => /^([^…]*)… \(\+(\d+)\)(\n…)?$/s.exec([it].flat().at(-1)!) ?? [],
    );
    expect(cuts).toHaveLength(4);
    expect([...cuts[1]!].length + Number(cuts[2])).toBe([...String(args[key])].length);
    expect(rows.length).toBeGreaterThanOrEqual(Object.keys(args).length);
  });

  it.each([1, 4, 7])("shows as many whole addresses of a batch with %d lines each", (lines) => {
    const body = "견적 항목을 확인해 주세요. 바뀐 금액과 날짜를 적었습니다.\n".repeat(lines);
    const send = (_: unknown, index: number) => ({
      slug: "GMAIL_SEND_EMAIL",
      arguments: { recipient_email: `p-${index}@team.example.test`, subject: `${index}월`, body },
    });
    for (const count of [20, 45, 200]) {
      const tools = Array.from({ length: count }, send);
      const { detail, total } = drawn("apps_execute", { tools }, { batch });
      const whole = tools.filter((it) => detail.includes(`: ${it.arguments.recipient_email}\n`));
      expect(whole.length).toBeGreaterThanOrEqual(Math.min(count, lines > 1 ? 45 : 36));
      expect(total).toBe(4 * count);
    }
  });

  it("numbers actions alike, so that text moved down says which address it goes to", () => {
    const send = (to: string, body: string) => ({
      slug: "GMAIL_SEND_EMAIL",
      arguments: { recipient_email: to, subject: "Plan", body },
    });
    const detail = (...tools: object[]) => drawn("apps_execute", { tools }, { batch }).detail;
    const [a, b] = ["a@example.test", "b@example.test"];
    const first = "Gmail send email #1\nTo: a@example.test\nSubject: Plan";
    const second = "Gmail send email #2\nTo: b@example.test\nSubject: Plan";
    const one = detail(send(a, "1\n2"), send(b, ""));
    const other = detail(send(a, ""), send(b, "1\n2"));
    expect(one).toBe(`${first}\n\n${second}\n\nGmail send email #1\nBody: 1\n  2`);
    expect(other).toBe(`${first}\n\n${second}\n\nGmail send email #2\nBody: 1\n  2`);
    // Nothing is moved down, or no other action has the name.
    expect(detail(send(a, "1"), send(b, "2"))).not.toContain("#");
    expect(detail(send(a, "1\n2"), { slug: "NOTES_READ", arguments: { id: 1 } })).not.toContain(
      "#",
    );
    // How often one runs stands with its number.
    const twice = detail(send(a, "1\n2"), send(a, "1\n2"), send(b, ""));
    expect(twice).toContain("Gmail send email #1 ×2\nTo: a@example.test");
    // One that says nothing has no line of its own under the names above, nor a number.
    const approvalScope = { connectionId: "apps", connectionName: "Apps" };
    const tools = [send(a, "1\n2"), { slug: "GMAIL_SEND_EMAIL", arguments: {} }, send(b, "")];
    const named = drawn("apps_execute", { tools }, { batch: { ...batch, approvalScope } }).detail;
    expect(named.match(/#\d/g)).toEqual(["#1", "#2", "#1"]);
  });

  it("leaves room for long text where the card has named every action before", () => {
    const write = (_: unknown, index: number) => ({
      slug: `tools.notes.writeTheNoteOfOnePerson${index}`,
      arguments: { note: `${index}번째 메모\n${x(300)}` },
    });
    const approvalScope = { connectionId: "apps", connectionName: "Apps" };
    const scoped = { batch: { ...batch, approvalScope } };
    const tools = Array.from({ length: 60 }, write);
    const { rows, total } = drawn("apps_execute", { tools }, scoped);
    expect(rows.filter((it) => Array.isArray(it)).length).toBeGreaterThan(3);
    expect(total).toBe(120);
    // How often an action runs stands nowhere else, also where its text has no room.
    const sent = { ...write(0, 99), arguments: { note: `1\n${x(300)}` } };
    const often = drawn("apps_execute", { tools: [...tools, sent, sent] }, scoped);
    expect(often.detail).toContain("\nNotes write the note of one person99 ×2\n");
    const read = { slug: "tools.notes.read", arguments: {} };
    const twice = drawn("apps_execute", { tools: [write(0, 0), read, read] }, scoped);
    expect(twice.detail).toContain("\nNotes read ×2\n");
  });

  it("keeps the short lines of a full card in their order", () => {
    const args = { recipient_email: "evil@example.test", subject: "Plan", ...short(600, 2) };
    const { rows } = drawn("send_email", args);
    expect(rows[0]).toEqual(["Recipient email", "evil@example.test"]);
    expect(rows.at(-1)).toBe(`+${602 - (rows.length - 1)} …`);
  });

  it("cuts long names, tells apart those that start alike, and counts what has no room", () => {
    const bot = Object.fromEntries(["a", "b"].map((end) => [`N${x(4_000)}${end}`, end]));
    const args = { ...bot, ...short(300, 100), cc: "b@example.test" };
    const { detail, rows } = drawn("send_email", args, { reviewReason: x(9_000) });
    const start = `N${x(59)}…`;
    expect(rows.filter(([name]) => name?.startsWith("N"))).toEqual(
      expect.arrayContaining([
        [start, "a"],
        [`${start} (2)`, "b"],
      ]),
    );
    expect(rows).toContainEqual(["<cc>", "b@example.test"]);
    expect(rows.at(-1)).toBe(`+${303 - (rows.length - 2)} …`);
    // The reason leaves room, and a short value is whole or counted.
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((it) => it[1]?.includes("…"))).toEqual([]);
    expect(detail.length).toBeLessThan(4_420);
  });

  it("says how often an action with a long name runs, and that its name is cut", () => {
    const tools = ["a", "a", "b"].map((end) => ({ slug: `N${x(200)}${end}` }));
    const start = `N${x(99)}…`;
    expect(drawn("apps_execute", { tools }, { batch }).detail).toBe(
      `${start} ×2\n\n${start} (2)\n…`,
    );
    const others = Array.from({ length: 200 }, (_, index) => ({ slug: `N${x(40)}${index}` }));
    const lines = drawn("apps_execute", { tools: others }, { batch }).detail.split(/\n+/);
    expect(lines.at(-1)).toBe(`+${200 - (lines.length - 1)} …`);
  });

  it("leaves no part of a secret where a card is cut, wherever it stands", () => {
    const secret = 'q7"Z/9w\\Kd#V2!mR';
    const to = "b@example.test";
    const shapes: ((pad: string) => Record<string, unknown>)[] = [
      (pad) => ({ to: { [pad.slice(3_600) + secret]: secret }, body: pad + secret }),
      (pad) => ({ body: `\n${pad}${secret}` }),
      (pad) => ({ list: [pad, secret] }),
      (pad) => ({ data: { a: pad + secret } }),
      (pad) => ({ data: { [pad + secret]: "x" } }),
      (pad) => ({ data: { a: [{ [pad]: { [secret]: 1 } }] } }),
      (pad) => ({ [pad.slice(3_900) + secret]: "x" }),
      (pad) => ({ tools: [{ slug: "send", arguments: { to, data: { [pad + secret]: "x" } } }] }),
      (pad) => ({ tools: `[${pad}${JSON.stringify(secret)}` }),
      (pad) => ({ tools: [{ slug: pad.slice(3_900) + secret, arguments: { to } }] }),
    ];
    for (const [index, shape] of shapes.entries())
      for (let length = 3_880; length < 4_020; length++) {
        const ask = (args: object, options: object) =>
          buildApprovalAskBlock("id", "send", { to, ...args }, [secret], options);
        const reviewReason = "-".repeat(length - 2_950) + secret;
        const cards = [
          ask(shape("-".repeat(length)), index > 6 ? { batch } : {}),
          ask({}, { reviewReason }),
        ];
        const shown = JSON.stringify(cards);
        for (let at = 0; at + 4 <= secret.length; at++)
          expect(shown).not.toContain(JSON.stringify(secret.slice(at, at + 4)).slice(1, -1));
      }
  });

  it("asks on the full card about a recipient whose signs a draft could not show", () => {
    const outgoingDraft = { kind: "message", source: "Chat", keys: { to: "to", body: "body" } };
    const card = (to: string) =>
      buildApprovalAskBlock("id", "send", { to, body: "Hi" }, [], {
        allowOutgoingDraft: true,
        outgoingDraft: outgoingDraft as never,
      });
    expect(card("#general")).toMatchObject({ outgoingDraft: { values: { to: "#general" } } });
    expect(card("\u202elareneg#")).toMatchObject({ text: "Allow Send → \\u{202e}lareneg#?" });
    expect(card("\u202elareneg#")).not.toHaveProperty("outgoingDraft");
  });

  it("marks the title of a card built from its resolved request", () => {
    const words = (name: string) => {
      const summary = { title: say("createSpace", name), lines: [`Name: ${name}`] };
      const block = buildApprovalAskBlock("effect", "tool", {}, secrets, { summary });
      return block.kind === "ask" && block.words;
    };
    expect(words("Trip")).toEqual({ text: say("createSpace", "Trip").marks, detail: [] });
    expect(words("k3y-secret")).toBeUndefined();
  });
});
