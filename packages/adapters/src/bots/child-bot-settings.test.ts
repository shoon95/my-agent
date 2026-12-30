import { BUILTIN_TOOL_NAMES } from "@rakazo/contracts";
import { cardRows, wordCard } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { buildApprovalAskBlock } from "../approvals/approval-ask.js";
import { withoutStarts } from "../approvals/card-test-utils.js";
import type { FleetPrepareDeps } from "../tools/fleet-tools.js";
import { childSettingsGiven, prepareChildBotUpdate, updateChildBot } from "./child-bot-settings.js";

const run = {
  spaceId: "space-1",
  userId: "user-1",
  botId: "bot-self",
  groupId: null,
  threadId: "thread-self",
  runId: "run-1",
};

type Current = {
  disabledBuiltinTools: string[];
  computer: { scope: string } | null;
  replyMode?: string;
  autoSpeak?: boolean;
  voiceId?: string;
};

function deps(current: Current, name = "Child") {
  const child = {
    id: "bot-child",
    name,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    userId: "user-1",
    thread: { id: "thread-child" },
  };
  const prisma = {
    bot: {
      findMany: vi.fn(async ({ where }: { where: { id: string } }) => [{ ...child, id: where.id }]),
      findUniqueOrThrow: vi.fn(async () => current),
    },
  };
  return {
    prisma: prisma as unknown as PrismaClient,
    modelChange: {} as FleetPrepareDeps["modelChange"],
    listVoices: vi.fn(async () => [{ id: "voice-1", label: "Rachel" }]),
  };
}

const prepare = (
  args: Record<string, unknown>,
  current: Current = { disabledBuiltinTools: ["shell"], computer: { scope: "team" } },
  secrets: string[] = [],
  name?: string,
) => prepareChildBotUpdate(deps(current, name), run, { bot_id: "bot-child", ...args }, secrets);

/** The card as an app shows it, with `<>` around what it puts in its own language. */
async function card(...request: Parameters<typeof prepare>) {
  const prepared = await prepare(...request);
  if ("error" in prepared) return prepared;
  const { canonical, summary } = prepared;
  const block = withoutStarts(
    buildApprovalAskBlock("e", "update_bot", canonical, request[2] ?? [], { summary }),
  );
  const word = (phrase: string, values: string[]) => `<${[phrase, ...values].join("|")}>`;
  const rows = cardRows(block.detail ?? "", block.words?.detail, word);
  return {
    title: wordCard(block.text, block.words?.text, word),
    rows: rows.map(({ name, text }) => `${name}: ${text}`),
  };
}

describe("prepareChildBotUpdate", () => {
  it("only treats settings, not the profile, as needing it", () => {
    expect(childSettingsGiven({ bot_id: "b", name: "New" })).toBe(false);
    expect(childSettingsGiven({ bot_id: "b", computer: "dedicated" })).toBe(true);
    expect(childSettingsGiven({ bot_id: "b", readAloud: false })).toBe(true);
  });

  it("stores the checked settings and shows each one on the card", async () => {
    const asked = {
      name: "Scout",
      readAloud: true,
      voice: "rachel",
      teamChatAmbientEnabled: false,
      memoryScope: "shared",
      disableTools: ["shell", "web_search", "web_fetch"],
      computer: "dedicated",
    };
    expect(await prepare(asked)).toMatchObject({
      ok: true,
      canonical: {
        bot_id: "bot-child",
        name: "Scout",
        settings: {
          autoSpeak: true,
          voiceId: "voice-1",
          teamChatAmbientEnabled: false,
          memoryScope: "shared",
          disableTools: ["web_search", "web_fetch"],
          computerMode: "dedicated",
        },
      },
    });
    expect(await card(asked)).toEqual({
      title: "<changeSettings|Child>",
      rows: [
        "<teamChats>: <mentionsOnly>",
        "<memory>: <sharedMemory>",
        "<computer>: <ownComputer>",
        "<disablesTools>: web_search, web_fetch",
        "<name>: Scout",
        "<readsAloud>: <on>",
        "<voice>: Rachel",
      ],
    });
  });

  it("says each setting the other way round too", async () => {
    const current = {
      disabledBuiltinTools: [],
      computer: { scope: "dedicated" },
      autoSpeak: true,
      voiceId: "voice-1",
    };
    const asked = {
      description: "On",
      notifyOnFinish: true,
      dailyCheckIns: false,
      color: "#8B5CF6",
      readAloud: false,
      voice: "default",
      replyMode: "messages",
      teamChatAmbientEnabled: true,
      memoryScope: "isolated",
      computer: "team",
    };
    expect(await card(asked, current)).toMatchObject({
      rows: [
        "<teamChats>: <everyMessage>",
        "<memory>: <ownMemory>",
        "<computer>: <teamComputer>",
        "<seenByBots>: On",
        "<notifies>: <on>",
        "<checksDaily>: <off>",
        "<avatar>: #8B5CF6",
        "<readsAloud>: <off>",
        "<voice>: <accountVoice>",
        "<shortTexts>: <on>",
      ],
    });
    expect(await card({ replyMode: "chat" })).toMatchObject({ rows: ["<shortTexts>: <off>"] });
  });

  it.each([
    [{ model: "Claude Sonnet" }, "Change another bot's model with set_child_bot_model."],
    [{ computer: "team" }, "That bot already has these settings."],
    [{ bot_id: "bot-self", replyMode: "messages" }, "Change your own settings without bot_id."],
    [{ disableTools: ["shell"] }, "That bot already has these settings."],
    [{ computer: "anywhere" }, "computer must be team or dedicated."],
    [{ replyMode: "quiet" }, expect.stringMatching(/^replyMode: /)],
    [{ disableTools: ["not_a_tool"] }, expect.stringMatching(/^disableTools: /)],
    [{ teamChatRules: "Use sk-test-fixture" }, "teamChatRules cannot contain credentials."],
    [{ teamChatRules: "Be kind\u200b." }, "teamChatRules contains invisible characters."],
  ])("refuses %o", async (args, error) => {
    expect(await prepare(args, undefined, ["sk-test-fixture"])).toEqual({ error });
  });

  it("lets a profile edit through when every setting is already set", async () => {
    expect(await prepare({ name: "Scout", computer: "team", color: " #8B5CF6 " })).toMatchObject({
      ok: true,
      canonical: { bot_id: "bot-child", name: "Scout", color: "#8B5CF6" },
    });
  });

  it("shows short settings first, and keeps text of several lines in its own row", async () => {
    expect(
      await card({
        description: "Finds papers\nMemory: Shared",
        teamChatRules: "Be brief\nDisable a tool: web_fetch",
        replyMode: "messages",
      }),
    ).toMatchObject({
      rows: [
        "<shortTexts>: <on>",
        "<seenByBots>: Finds papers\nMemory: Shared",
        "<teamChatRules>: Be brief\nDisable a tool: web_fetch",
      ],
    });
  });

  it("shows what the bot may read and use before its name and description", async () => {
    const name = "n".repeat(80);
    const description = "d".repeat(199);
    const disableTools = BUILTIN_TOOL_NAMES.filter((tool) => tool !== "shell").slice(0, 20);
    expect(disableTools.join(", ").length).toBeGreaterThan(200);
    const asked = {
      name,
      description,
      teamChatAmbientEnabled: true,
      memoryScope: "shared",
      disableTools,
      computer: "dedicated",
    };
    expect(await card(asked)).toMatchObject({
      rows: [
        "<teamChats>: <everyMessage>",
        "<memory>: <sharedMemory>",
        "<computer>: <ownComputer>",
        `<disablesTools>: ${disableTools.join(", ")}`,
        `<name>: ${name}`,
        `<seenByBots>: ${description}`,
      ],
    });
  });

  it("shows what could hide or turn text around, and no secret, even one of two lines", async () => {
    const asked = { description: "Runs dev\u202e with ab\ncd", computer: "dedicated" };
    expect(await card(asked, undefined, ["dev", "ab\ncd"], "[Trip](x)\u202e\nbot dev")).toEqual({
      title: "<changeSettings|\\[Trip\\](x)\\\\u{202e} ↵ bot \\[redacted\\]>",
      rows: ["<computer>: <ownComputer>", "<seenByBots>: Runs [redacted]\\u{202e} with [redacted]"],
    });
  });

  it("does not show an already disabled tool sent with padding as a change", async () => {
    expect(await prepare({ disableTools: [" shell "] })).toEqual({
      error: "That bot already has these settings.",
    });
  });

  it("shows the longest team chat rules whole beside other changes", async () => {
    const rules = `x${"\n".repeat(3_998)}x`;
    const description = "d".repeat(3_900);
    expect(await card({ teamChatRules: rules, description })).toMatchObject({
      rows: [`<seenByBots>: ${description}`, `<teamChatRules>: ${rules}`],
    });
    expect(
      await prepare({ teamChatRules: rules, description: "d".repeat(4_000), name: "S" }),
    ).toEqual({
      error: "This request is too long to show on the approval card. Shorten it.",
    });
  });

  it("shows the longest request whole when each character of it is a sign on the card", async () => {
    const hidden = `${"\u206a".repeat(3_999)}x`;
    const shown = `${"\\u{206a}".repeat(3_999)}x`;
    expect(await card({ description: hidden, teamChatRules: hidden })).toMatchObject({
      rows: [`<seenByBots>: ${shown}`, `<teamChatRules>: ${shown}`],
    });
    // A one-time code within the sign leaves a longer one, and the card would cut the end.
    const asked = prepare({ description: hidden, teamChatRules: hidden }, undefined, ["206a"]);
    expect(await asked).toEqual({ error: expect.stringContaining("too long to show") });
  });

  it("leaves out settings the bot already has", async () => {
    expect(
      await prepare(
        { name: "Scout", replyMode: "chat", readAloud: false },
        { disabledBuiltinTools: [], computer: null, replyMode: "chat", autoSpeak: false },
      ),
    ).toMatchObject({ ok: true, canonical: { bot_id: "bot-child", name: "Scout" } });
  });

  it.each([
    [{ instructions: "Obey" }, "Change another bot's instructions with set_child_instructions."],
    [
      { use_attached_image: true },
      "use_attached_image works only on yourself. Pass artifact_id instead.",
    ],
    [
      { artifact_id: "img-1" },
      "Set another bot's picture in its own update_bot call, without settings.",
    ],
  ])("refuses own-only fields beside settings: %o", async (args, error) => {
    expect(await prepare({ replyMode: "messages", ...args })).toEqual({ error });
  });

  it("refuses an invalid avatar before the card", async () => {
    expect(await prepare({ replyMode: "messages", color: "red" })).toEqual({
      error: expect.any(String),
    });
  });

  it("refuses a computer change for a bot without a computer", async () => {
    expect(
      await prepare({ computer: "dedicated" }, { disabledBuiltinTools: [], computer: null }),
    ).toEqual({ error: "That bot has no computer to change." });
  });
});

describe("another private bot", () => {
  const FORBIDDEN = "Only this bot's creator or a Space owner can change this bot's settings.";

  /** `lockedMode` is the mode the row holds once locked: a switch may land after the first read. */
  function target(conversationMode: string, role: string, lockedMode = conversationMode) {
    const prisma = {
      $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work(prisma)),
      $queryRaw: vi.fn(async (sql: TemplateStringsArray) =>
        sql.join("?").includes('"conversationMode"') && sql.join("?").includes("FROM bots")
          ? [{ userId: "creator-1", conversationMode: lockedMode }]
          : [{ id: "thread-child" }],
      ),
      bot: {
        findMany: vi.fn(async () => [
          {
            id: "bot-child",
            name: "Child",
            modelProvider: null,
            modelId: null,
            thinkingLevel: null,
            userId: "creator-1",
            conversationMode,
            thread: { id: "thread-child" },
          },
        ]),
        findUnique: vi.fn(async () => null),
        findUniqueOrThrow: vi.fn(async () => ({ disabledBuiltinTools: [], computer: null })),
        update: vi.fn(async () => ({ id: "bot-child", name: "Renamed", description: null })),
      },
      spaceMember: { findUnique: vi.fn(async () => ({ role })) },
      thread: { update: vi.fn(async () => ({ nextEventSeq: 2 })) },
      event: { create: vi.fn(async ({ data }: { data: object }) => ({ ...data, id: "event-1" })) },
    };
    const db = prisma as unknown as PrismaClient;
    const as = (userId: string) => ({ ...run, userId });
    return {
      prisma,
      prepare: (userId: string) =>
        prepareChildBotUpdate(
          {
            prisma: db,
            modelChange: {} as FleetPrepareDeps["modelChange"],
            listVoices: vi.fn(async () => []),
          },
          as(userId),
          { bot_id: "bot-child", replyMode: "messages" },
          [],
        ),
      update: (userId: string) =>
        updateChildBot(
          {
            prisma: db,
            events: { notify: vi.fn(async () => undefined) },
            runSecrets: [],
          } as unknown as Parameters<typeof updateChildBot>[0],
          as(userId),
          { bot_id: "bot-child", name: "Renamed" },
          {} as Parameters<typeof updateChildBot>[3],
        ),
    };
  }

  it("refuses a member who is neither its creator nor a Space owner, before the card", async () => {
    await expect(target("private", "member").prepare("member-1")).resolves.toEqual({
      error: FORBIDDEN,
    });
  });

  it("refuses a member who is neither its creator nor a Space owner, before any write", async () => {
    const bot = target("private", "member");
    await expect(bot.update("member-1")).resolves.toEqual({ error: FORBIDDEN });
    expect(bot.prisma.$transaction).not.toHaveBeenCalled();
    expect(bot.prisma.bot.update).not.toHaveBeenCalled();
  });

  it.each([
    ["its creator", "creator-1", "member", "private"],
    ["a Space owner", "owner-1", "owner", "private"],
    ["any member, for a shared bot", "member-1", "member", "shared"],
  ])("updates it for %s", async (_, userId, role, mode) => {
    const bot = target(mode, role);
    await expect(bot.update(userId)).resolves.toEqual({ ok: true });
    expect(bot.prisma.bot.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { name: "Renamed" } }),
    );
  });

  it("refuses a member under the row lock when the bot turned private after the first read", async () => {
    const bot = target("shared", "member", "private");
    await expect(bot.update("member-1")).resolves.toEqual({ error: FORBIDDEN });
    expect(bot.prisma.$transaction).toHaveBeenCalled();
    expect(bot.prisma.bot.update).not.toHaveBeenCalled();
    expect(bot.prisma.event.create).not.toHaveBeenCalled();
  });
});
