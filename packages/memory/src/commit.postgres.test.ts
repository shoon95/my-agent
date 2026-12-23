import type { AdapterContext, MemoryCommitRequest, MemorySource } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createMemorySuggestion,
  runAsSystem,
  runAsTenant,
  TemporaryChatError,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MarkdownMemoryStore } from "./index.js";

const databaseUrl = process.env.DATABASE_URL;
// Agent runs save memory in the worker, outside any request.
const MEMORY_SAVE = "agent run memory save";
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("memory commits (PostgreSQL)", () => {
  const context: AdapterContext = {
    operationId: "memory-commit-test",
    traceId: "memory-commit-test",
    spaceId: "memory-commit-space",
    userId: "memory-commit-user",
    signal: new AbortController().signal,
  };
  let prisma: PrismaClient;
  let store: MarkdownMemoryStore;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    store = new MarkdownMemoryStore(prisma);
    close = async () => {
      await prisma.$disconnect();
      await db.pool.end();
    };
    await asSystem(prisma).organization.create({
      data: {
        id: context.spaceId,
        name: "Memory Test Organization",
        slug: context.spaceId,
        createdAt: new Date(),
        spaces: {
          create: {
            id: context.spaceId,
            name: "Memory Test Space",
            bots: {
              create: {
                id: "memory-commit-bot",
                userId: context.userId,
                name: "Memory Test Bot",
                color: "ink",
                thread: {
                  create: {
                    id: "memory-commit-thread",
                    spaceId: context.spaceId,
                    userId: context.userId,
                  },
                },
              },
            },
          },
        },
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await asSystem(prisma).organization.deleteMany({ where: { id: context.spaceId } });
    } finally {
      await close();
    }
  });

  function request(path: string, content: string): MemoryCommitRequest {
    return {
      scope: "user",
      path,
      content,
      source: { kind: "run", runId: `run-${content}`, threadId: "memory-commit-thread" },
    };
  }

  async function document(path: string) {
    return prisma.memoryDocument.findFirstOrThrow({
      where: { spaceId: context.spaceId, path },
      include: { revisions: { orderBy: { revision: "asc" } } },
    });
  }

  it.each(["user", "bot"] as const)(
    "retries overlapping %s saves with fresh revisions and matching history",
    (scope) =>
      runAsSystem(MEMORY_SAVE, async () => {
        const path = `concurrent-${scope}.md`;
        const write = (content: string): MemoryCommitRequest => ({
          ...request(path, content),
          scope,
          botId: scope === "bot" ? "memory-commit-bot" : undefined,
        });
        const initial = await store.commit(write("initial"), context);
        let reads = 0;
        const bothRead = deferred();
        const concurrentStore = new MarkdownMemoryStore(
          prisma.$extends({
            query: {
              memoryDocument: {
                async findFirst({ args, query }) {
                  const result = await query(args);
                  reads += 1;
                  // Both first attempts see revision 1 before either can write.
                  if (reads === 2) bothRead.resolve();
                  if (reads <= 2) await bothRead.promise;
                  return result;
                },
              },
            },
          }) as PrismaClient,
        );

        const results = await Promise.allSettled([
          concurrentStore.commit(write("first"), context),
          concurrentStore.commit(write("second"), context),
        ]);

        expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
        expect(reads).toBe(3);
        const saved = results.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        expect(saved.map((result) => result.revision).sort()).toEqual([2, 3]);
        const current = await document(path);
        expect(current.revision).toBe(3);
        expect(current.content).toBe(saved.find((result) => result.revision === 3)!.content);
        expect(current.revisions).toHaveLength(3);
        for (const result of [initial, ...saved]) {
          expect(
            current.revisions.find((revision) => revision.revision === result.revision),
          ).toMatchObject({
            documentId: result.id,
            revision: result.revision,
            content: result.content,
            sourceRunId: `run-${result.content}`,
            sourceThreadId: "memory-commit-thread",
          });
        }
      }),
  );

  it.each([false, true])(
    "rolls back a rejected history insert and permits a caller retry (existing: %s)",
    (existing) =>
      runAsSystem(MEMORY_SAVE, async () => {
        const path = `rejected-${existing}.md`;
        if (existing) await store.commit(request(path, "initial"), context);
        const before = await prisma.memoryDocument.findMany({
          where: { spaceId: context.spaceId, path },
          include: { revisions: true },
        });
        let inserts = 0;
        const rejectingStore = new MarkdownMemoryStore(
          prisma.$extends({
            query: {
              memoryRevision: {
                async create({ args, query }) {
                  inserts += 1;
                  // Make PostgreSQL reject the history row after the document write.
                  return query({
                    ...args,
                    data: {
                      ...args.data,
                      document: undefined,
                      documentId: "missing-memory-document",
                    },
                  });
                },
              },
            },
          }) as PrismaClient,
        );

        await expect(
          rejectingStore.commit(request(path, "rejected"), context),
        ).rejects.toMatchObject({
          code: "P2003",
        });
        expect(inserts).toBe(1);
        expect(
          await prisma.memoryDocument.findMany({
            where: { spaceId: context.spaceId, path },
            include: { revisions: true },
          }),
        ).toEqual(before);

        const retried = await store.commit(request(path, "rejected"), context);
        expect(retried.revision).toBe(existing ? 2 : 1);
        const current = await document(path);
        expect(current.revisions).toHaveLength(retried.revision);
        expect(current.revisions.at(-1)).toMatchObject({
          revision: retried.revision,
          content: retried.content,
        });
      }),
  );

  it("bounds conflict retries, preserves only committed saves, and allows a later retry", () =>
    runAsSystem(MEMORY_SAVE, async () => {
      const path = "exhausted.md";
      await store.commit(request(path, "initial"), context);
      let attempts = 0;
      const conflictingStore = new MarkdownMemoryStore(
        prisma.$extends({
          query: {
            memoryDocument: {
              async findFirst({ args, query }) {
                const result = await query(args);
                attempts += 1;
                // Invalidate every attempted snapshot with a separate committed save.
                await store.commit(request(path, `winner-${attempts}`), context);
                return result;
              },
            },
          },
        }) as PrismaClient,
      );

      await expect(
        conflictingStore.commit(request(path, "rejected"), context),
      ).rejects.toMatchObject({
        code: "P2034",
      });
      expect(attempts).toBe(3);
      const current = await document(path);
      expect(current).toMatchObject({ revision: 4, content: "winner-3" });
      expect(current.revisions.map(({ revision, content }) => ({ revision, content }))).toEqual([
        { revision: 1, content: "initial" },
        { revision: 2, content: "winner-1" },
        { revision: 3, content: "winner-2" },
        { revision: 4, content: "winner-3" },
      ]);

      const retried = await store.commit(request(path, "rejected"), context);
      expect(retried.revision).toBe(5);
      const afterRetry = await document(path);
      expect(afterRetry).toMatchObject({ revision: 5, content: "rejected" });
      expect(afterRetry.revisions).toHaveLength(5);
      expect(afterRetry.revisions.at(-1)).toMatchObject({ revision: 5, content: "rejected" });
    }));

  describe("임시 대화에서 나온 기억", () => {
    const { spaceId, userId } = context;
    const botId = "memory-commit-bot";
    const [sideChat, temporaryChat] = ["side-chat", "temporary-chat"];
    const from = (threadId: string): MemorySource => ({ kind: "run", runId: "run-1", threadId });
    const inTenant = <T>(work: () => Promise<T>) => runAsTenant({ spaceId, userId }, work);
    const facts = (scope: MemoryCommitRequest["scope"], source: MemorySource) => ({
      scope,
      ...(scope === "user" ? {} : { botId }),
      ...(scope === "member" ? { memberUserId: userId } : {}),
      path: "facts.md",
      content: "매운 음식을 못 먹는다",
      source,
    });

    beforeAll(async () => {
      const db = asSystem(prisma);
      const { id: sideChatOfMessageId } = await db.message.create({
        data: { threadId: "memory-commit-thread", seq: 0, role: "user", blocks: [] },
      });
      const beside = { spaceId, userId, memberUserId: userId, sideChatOfMessageId };
      await db.thread.create({ data: { ...beside, id: sideChat } });
      await db.thread.create({
        data: { ...beside, id: temporaryChat, temporaryUntil: new Date() },
      });
    });

    it.each(["user", "bot", "member"] as const)("%s 기억에 저장하지 않는다", async (scope) => {
      for (const threadId of [temporaryChat, "already-deleted-chat"])
        await expect(
          inTenant(() => store.commit(facts(scope, from(threadId)), context)),
        ).rejects.toThrow(TemporaryChatError);
      const { documents } = await inTenant(() => store.read(facts(scope, from("")), context));
      expect(documents.filter(({ path }) => path === "facts.md")).toEqual([]);
    });

    it("이미 있는 기억을 지우지 않는다", async () => {
      const saved = await inTenant(() => store.commit(facts("user", from(sideChat)), context));
      const remove = (source: MemorySource) =>
        inTenant(() =>
          store.remove({ id: saved.id, scope: "user", path: saved.path, source }, context),
        );
      await expect(remove(from(temporaryChat))).rejects.toThrow(TemporaryChatError);
      await expect(remove(from(sideChat))).resolves.toEqual({ removed: true });
    });

    it("팀 기억으로 추천하지 않는다", async () => {
      const suggest = (sourceThreadId: string) => {
        const said = { content: `${sourceThreadId}에서 나온 말`, sourceRunId: "run-1" };
        const suggestion = { spaceId, botId, proposerUserId: userId, sourceThreadId, ...said };
        return inTenant(() => createMemorySuggestion(prisma, suggestion));
      };
      await expect(suggest(temporaryChat)).rejects.toThrow(TemporaryChatError);
      await expect(suggest(sideChat)).resolves.toMatchObject({ status: "created" });
    });

    it("사람이 설정에서 고치는 기억은 대화와 상관없이 저장한다", async () => {
      const saved = await inTenant(() => store.commit(facts("bot", { kind: "person" }), context));
      expect(saved.revision).toBe(1);
    });

    it("표시는 곁가지 대화에만 넣을 수 있다", async () => {
      const mark = { where: { botId }, data: { temporaryUntil: new Date() } };
      await expect(inTenant(() => prisma.thread.update(mark))).rejects.toThrow(
        "threads_temporary_chk",
      );
    });
  });
});
