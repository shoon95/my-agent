import { RPCHandler } from "@orpc/server/fetch";
import type { Actor, Bot, SpaceNavigation } from "@rakazo/contracts";
import { say } from "@rakazo/core";
import { expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "user@example.test",
  isDeploymentOwner: false,
};

function spaceWithPhotoAvatars(pausedAt: Date | null = null) {
  const createdAt = new Date("2026-08-19T00:00:00Z");
  const color = `data:image/png;base64,${"abcd".repeat(4000)}`;
  const instructionHistory = Array.from({ length: 20 }, (_, index) => ({
    id: `version-${index}`,
    instructions: "Past instructions. ".repeat(125),
    createdAt: createdAt.toISOString(),
    reason: "Manual edit",
  }));
  const bots = Array.from({ length: 20 }, (_, index) => ({
    id: `bot-${index}`,
    name: `Bot ${index}`,
    spaceId: actor.spaceId,
    userId: actor.userId,
    conversationMode: "shared",
    description: "",
    instructions: "Current instructions",
    instructionHistory,
    color,
    notifyOnFinish: true,
    pinned: false,
    sectionId: null,
    archivedAt: null,
    parentBotId: null,
    memoryScope: null,
    createdAt,
    updatedAt: createdAt,
    thread: { id: `thread-${index}`, reads: [] },
    memberThreads: [],
    runs: [],
    computer: null,
  }));
  const findMany = vi.fn(async ({ where }: { where: { id?: string; conversationMode?: string } }) =>
    bots.filter(
      (bot) =>
        (!where.id || bot.id === where.id) &&
        (!where.conversationMode || bot.conversationMode === where.conversationMode),
    ),
  );
  const deps = {
    env: {},
    prisma: {
      space: { findUnique: async () => null },
      spaceMember: {
        findUnique: async () => ({ organizationId: "org-1", member: { role: "owner" } }),
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              spaceId: actor.spaceId,
              role: "owner",
              space: {
                name: "Home",
                isDefault: true,
                deletingAt: null,
                pausedAt,
              },
            },
          ])
          .mockResolvedValue([]),
        groupBy: async () => [{ spaceId: actor.spaceId, _count: { _all: 1 } }],
      },
      bot: {
        findMany,
        groupBy: async () => [{ spaceId: actor.spaceId, _count: { _all: bots.length } }],
      },
      chatGroup: { findMany: async () => [] },
      botSection: { findMany: async () => [] },
      externalConversation: { findMany: async () => [] },
      botDeletion: { groupBy: async () => [] },
      $queryRaw: async () => [],
    },
  } as unknown as RouterDeps;
  const handler = new RPCHandler(createRouter(deps));

  async function call<T>(path: string, input: object): Promise<T> {
    const { response } = await handler.handle(
      new Request(`http://localhost/rpc/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json: input }),
      }),
      { prefix: "/rpc", context: { actor } },
    );
    expect(response?.status).toBe(200);
    const body = await response!.text();
    return (JSON.parse(body) as { json: T }).json;
  }

  return { call, color, bots, findMany, instructionHistory, prisma: deps.prisma };
}

it("keeps instruction history out of the roster and returns it on the single-bot read", async () => {
  const { call, color, bots, findMany, instructionHistory } = spaceWithPhotoAvatars();
  const roster = await call<SpaceNavigation>("spaces/list", {});
  expect(roster.current.bots).toHaveLength(bots.length);
  expect(roster.current.bots[0]?.color).toBe(color);
  expect(roster.spaces[0]?.bots[0]?.color).toBe(color);
  expect(
    [...roster.current.bots, ...(roster.spaces[0]?.bots ?? [])].filter((bot) =>
      Object.hasOwn(bot, "instructionHistory"),
    ).length,
  ).toBe(0);
  expect(findMany).toHaveBeenLastCalledWith(
    expect.objectContaining({ omit: { instructionHistory: true, instructions: true } }),
  );

  const bot = await call<Bot>("bots/get", { botId: bots[0]!.id });
  expect(bot.instructionHistory).toEqual(instructionHistory);
  expect(findMany).toHaveBeenLastCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ id: bot.id }) }),
  );
});

it("replaces inline photos with versioned files for roster clients that request them", async () => {
  const { call, bots } = spaceWithPhotoAvatars();
  const roster = await call<SpaceNavigation>("spaces/list", { avatarFiles: true });
  for (const bot of roster.current.bots) {
    expect(bot.color).toMatch(new RegExp(`^/api/v1/bot-avatars/space-1/${bot.id}/[a-f0-9]{32}$`));
  }
  expect(roster.spaces[0]?.bots.map((bot) => bot.color)).toEqual(
    roster.current.bots.map((bot) => bot.color),
  );
  expect(roster.current.bots).toHaveLength(bots.length);
});

it("keeps photos inline for a paused Space when the roster client requests avatar files", async () => {
  const { call, color } = spaceWithPhotoAvatars(new Date("2026-08-20T00:00:00Z"));
  const roster = await call<SpaceNavigation>("spaces/list", { avatarFiles: true });
  expect(roster.current.paused).toBe(true);
  expect(roster.spaces[0]?.paused).toBe(true);
  expect(roster.current.bots[0]?.color).toBe(color);
  expect(roster.spaces[0]?.bots[0]?.color).toBe(color);
});

it("gives apps the words of an approval's question in every chat list", async () => {
  const { call, bots, prisma } = spaceWithPhotoAvatars();
  const [row] = bots;
  const spaceIds = [actor.spaceId, "space-2"];
  const { text, marks } = say("allow", "Send email → weekly\\_report");
  const ask = { kind: "ask", text, detail: "To: kim", words: { text: marks, detail: [] } };
  const inSpaces = (rows: { spaceId: string }[]) => ({
    findMany: vi.fn(async ({ where }: { where: object }) =>
      rows.filter(({ spaceId }) => JSON.stringify(where).includes(spaceId)),
    ),
  });
  const chat = (spaceId: string) => ({
    ...row,
    id: `chat-${spaceId}`,
    spaceId,
    thread: { id: `thread-${spaceId}`, reads: [] },
  });
  const space = { name: "Home", isDefault: false, deletingAt: null, pausedAt: null };
  const memberships = spaceIds.map((spaceId) => ({ spaceId, role: "owner", space }));
  const members = inSpaces(memberships);
  members.findMany.mockResolvedValueOnce(memberships);
  Object.assign(prisma, {
    spaceMember: { ...prisma.spaceMember, ...members },
    bot: { ...prisma.bot, ...inSpaces(spaceIds.map(chat)) },
    chatGroup: inSpaces(
      spaceIds.map((spaceId) => ({
        ...chat(spaceId),
        members: ["bot-1", "bot-2"].map((id) => ({ bot: { ...row, id } })),
      })),
    ),
    $queryRaw: async (query: { sql: string; values: unknown[] }) =>
      query.sql.includes("FROM messages")
        ? (query.values[0] as string[]).map((threadId) => ({
            ...{ id: "message-1", threadId, seq: 1, role: "bot", runId: null },
            ...{ createdAt: row!.createdAt, kinds: ["ask"], blocks: [ask] },
          }))
        : [],
  });
  const { current, spaces } = await call<SpaceNavigation>("spaces/list", {});
  const chats = [current, ...spaces].flatMap((space) => [...space.bots, ...space.groups]);
  expect(chats).toHaveLength(6);
  for (const { preview, previewCard } of chats) {
    // Apps from before the words keep their line.
    expect(preview).toBe("Allow Send email → weekly_report?");
    // Not the detail of the card, which no list shows.
    expect(previewCard).toEqual({ text, words: marks });
  }
});
