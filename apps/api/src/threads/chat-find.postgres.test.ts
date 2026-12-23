import type { MessageBlock } from "@rakazo/contracts";
import { CHAT_FIND_LIMIT } from "@rakazo/contracts";
import { createDb, createThreadMessage, runAsSystem, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findInChat } from "./chat-find.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres.each([true, false])("find in chat with encryptContent %s", (encryptContent) => {
  const suffix = `${process.pid}-${Date.now()}-${encryptContent}`;
  const userId = `chat-find-user-${suffix}`;
  const organizationId = `chat-find-org-${suffix}`;
  const spaceId = `chat-find-space-${suffix}`;
  const botId = `chat-find-bot-${suffix}`;
  const threadId = `chat-find-thread-${suffix}`;
  const otherThreadId = `chat-find-other-${suffix}`;
  const actor = { userId, spaceId, email: `${userId}@rakazo.test`, isDeploymentOwner: false };
  let db: ReturnType<typeof createDb>;

  const system = <T>(work: () => Promise<T>) => runAsSystem("test fixture", work);
  const post = async (blocks: MessageBlock[], thread = threadId) =>
    (
      await system(() =>
        createThreadMessage(db.prisma, { threadId: thread, role: "bot", botId, blocks }),
      )
    ).id;
  const say = (text: string, thread?: string) => post([{ kind: "text", text }], thread);
  const find = (query: string) => runAsTenant(actor, () => findInChat(db.prisma, threadId, query));

  beforeAll(() =>
    system(async () => {
      db = createDb(databaseUrl!, { encryptContent });
      const { prisma } = db;
      await prisma.user.create({
        data: { id: userId, name: userId, email: actor.email, emailVerified: false },
      });
      await prisma.organization.create({
        data: { id: organizationId, name: "Find", slug: organizationId, createdAt: new Date() },
      });
      await prisma.space.create({ data: { id: spaceId, organizationId, name: "General" } });
      await prisma.bot.create({ data: { id: botId, spaceId, userId, name: "Ada", color: "ink" } });
      await prisma.thread.create({ data: { id: threadId, spaceId, userId, botId } });
      await prisma.thread.create({
        data: { id: otherThreadId, spaceId, userId, memberBotId: botId, memberUserId: userId },
      });
    }),
  );

  afterAll(async () => {
    await db?.prisma.organization.deleteMany({ where: { id: organizationId } });
    await db?.prisma.user.deleteMany({ where: { id: userId } });
    await db?.prisma.$disconnect();
    await db?.pool.end();
  });

  it("finds the chat's own messages past the first page, newest first", async () => {
    const oldest = await say("주간회의에서 정한 할 일");
    const file = await post([
      {
        kind: "file",
        artifactId: "artifact",
        name: "회의록.pdf",
        mimeType: "application/pdf",
        size: 1,
      },
    ]);
    await say("다른 대화의 회의", otherThreadId);
    const seq = 1_000;
    await system(() =>
      db.prisma.message.createMany({
        data: Array.from({ length: 501 }, (_, index) => ({
          threadId,
          seq: seq + index,
          role: "bot",
          botId,
          blocks: [{ kind: "text", text: `평범한 이야기 ${index}` }],
        })),
      }),
    );
    expect(await find("회의")).toEqual({ messageIds: [file, oldest], more: false });
    expect(await find("할일")).toEqual({ messageIds: [oldest], more: false });
    expect(await find(" ")).toEqual({ messageIds: [], more: false });

    const many = await find("이야기");
    expect(many.messageIds).toHaveLength(CHAT_FIND_LIMIT);
    expect(many.more).toBe(true);

    await system(() => db.prisma.message.delete({ where: { id: oldest } }));
    expect(await find("할일")).toEqual({ messageIds: [], more: false });
  });

  it("counts a new bot's notice and the reply it is drawn in as one match", async () => {
    const notice = (name: string) => post([{ kind: "child_bot", botId, name, status: "created" }]);
    await notice("마케팅봇");
    const named = await say("마케팅봇을 만들었어요");
    const unnamed = await notice("회계봇");
    await say("새 봇을 만들었어요");
    expect((await find("마케팅봇")).messageIds).toEqual([named]);
    expect((await find("회계봇")).messageIds).toEqual([unnamed]);
    await notice("여행봇1");
    const latest = await notice("여행봇2");
    await say("새 봇 2개를 만들었어요");
    expect((await find("여행봇")).messageIds).toEqual([latest]);
  });

  it("leaves out what the chat hides from this person", async () => {
    const card = (requestedByUserId: string): MessageBlock => ({
      kind: "app_connect",
      provider: "notion",
      name: "비밀 노트",
      description: "",
      logo: null,
      status: "pending",
      requestedByUserId,
    });
    await post([card("someone-else")]);
    await post([{ kind: "delivery" }, { kind: "text", text: "비밀 노트" }]);
    const own = await post([card(userId)]);
    expect((await find("비밀노트")).messageIds).toEqual([own]);
  });
});
