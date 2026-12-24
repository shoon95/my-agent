import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackgroundJob, JobPublisher } from "@rakazo/adapter-kit";
import { routineWakeupJob } from "@rakazo/adapter-kit";
import {
  asSystem,
  clearThread,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { cliSessionSweeper } from "../../cli-models/runtime.js";
import { CLAUDE_CODE_PROVIDER_ID } from "../../providers/cli-model/claude-code/provider-id.js";
import { saveSession, workingFolder } from "../../providers/cli-model/claude-code/sessions.js";
import { createRunReconciler } from "../assembly/run-runtime.js";
import { createJobReconciler, createPostgresReconciliationLeadership } from "./job-reconciler.js";
import { GraphileJobPublisher } from "./wakeup.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("job reconciliation leadership (PostgreSQL contract)", () => {
  it("elects one session and hands leadership to a follower after release", async () => {
    const pool = new Pool({ connectionString: databaseUrl!, max: 2 });
    const lockId = -Math.min(process.pid, 2_000_000_000);
    const first = createPostgresReconciliationLeadership(pool, { lockId });
    const second = createPostgresReconciliationLeadership(pool, { lockId });

    try {
      await expect(first.tryAcquire()).resolves.toBe(true);
      await expect(second.tryAcquire()).resolves.toBe(false);

      await first.release();
      await expect(second.tryAcquire()).resolves.toBe(true);
    } finally {
      await first.release();
      await second.release();
      await pool.end();
    }
  });
});

describePostgres("bounded routine reconciliation (PostgreSQL contract)", () => {
  it("reads stable routine pages from the current schema in one pass", async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const address = `reconciler-${randomUUID()}@example.test`;
    const queue = new GraphileJobPublisher(db.pool);
    const prefix = `routine-${randomUUID()}-`;
    let identity: Awaited<ReturnType<typeof provisionMessagingIdentity>> | undefined;
    try {
      identity = await runAsSystem("reconciliation fixture", () =>
        provisionMessagingIdentity(db.prisma, { provider: "email", address }),
      );
      const nextRunAt = new Date(Date.now() - 1_000);
      await system.routine.createMany({
        data: Array.from({ length: 250 }, (_, i) => ({
          spaceId: identity!.spaceId,
          userId: identity!.userId,
          botId: identity!.botId,
          threadId: identity!.threadId,
          id: `${prefix}${String(i).padStart(4, "0")}`,
          name: "Recovery fixture",
          prompt: "fixture",
          crons: ["* * * * *"],
          active: true,
          nextRunAt,
        })),
      });
      const published: BackgroundJob[] = [];
      const jobs: JobPublisher = {
        enqueue: async (job) => {
          published.push(job);
        },
        enqueueIn: async (_, job) => jobs.enqueue(job),
        enqueueManyIn: async () => undefined,
        cancelIn: async () => undefined,
        cancel: async () => undefined,
        close: async () => undefined,
      };
      const run = (maxPagesPerPass: number) =>
        runAsSystem("reconcile jobs", () =>
          createJobReconciler({ prisma: db.prisma, jobs }, { maxPagesPerPass }).reconcileOnce(),
        );
      // Other due routines in a shared database can join a page, so only one page's
      // size is asserted globally and the drained set is checked for this fixture.
      await run(1);
      expect(published.filter((job) => job.name === "routine.wakeup")).toHaveLength(100);
      published.length = 0;
      await run(10);
      const routines = published.filter((job) => job.replaceKey?.startsWith(`routine:${prefix}`));
      expect(routines).toHaveLength(250);
      // A publisher outside Graphile must still receive repairs when unused jobs remain.
      await queue.enqueue(routineWakeupJob(`${prefix}0000`, new Date(Date.now() + 3600000)));
      await queue.enqueue(routineWakeupJob(`${prefix}0001`, nextRunAt));
      published.length = 0;
      await run(10);
      const repairs = published.map((job) => job.replaceKey);
      expect(repairs).toContain(`routine:${prefix}0000`);
      expect(repairs).toContain(`routine:${prefix}0001`);
      expect(new Set(routines.map((job) => job.replaceKey)).size).toBe(250);
      expect(routines.every((job) => job.availableAt?.getTime() === nextRunAt.getTime())).toBe(
        true,
      );
    } finally {
      await queue.cancel(`routine:${prefix}0000`);
      await queue.cancel(`routine:${prefix}0001`);
      await queue.close();
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});

describePostgres("temporary chats in the periodic pass (PostgreSQL contract)", () => {
  it("deletes a temporary chat once its day has passed", async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const jobs = new GraphileJobPublisher(db.pool);
    try {
      const { spaceId, userId, threadId, botId } = await provisionMessagingIdentity(system, {
        provider: "test",
        address: randomUUID(),
      });
      const anchor = await system.message.create({
        data: { threadId, seq: 0, role: "bot", botId, blocks: [] },
      });
      const owner = { spaceId, userId, memberUserId: userId, sideChatOfMessageId: anchor.id };
      const expired = await system.thread.create({
        data: { ...owner, temporaryUntil: new Date() },
      });
      const plain = await system.thread.create({ data: owner });

      const reconciler = createRunReconciler({
        prisma: db.prisma,
        jobs,
        events: { notify: async () => undefined } as never,
        cloudAgent: null,
        paymentWallet: null,
      } as never);
      await runAsSystem("reconcile jobs", () => reconciler.reconcileOnce());
      await reconciler.stop();

      const left = await system.thread.findMany({ where: { id: { in: [expired.id, plain.id] } } });
      expect(left.map(({ id }) => id)).toEqual([plain.id]);
    } finally {
      await jobs.close();
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});

describePostgres("a model CLI's saved sessions in the periodic pass (PostgreSQL contract)", () => {
  it("removes a chat's session once the chat is cleared, and keeps another chat's", async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const jobs = new GraphileJobPublisher(db.pool);
    const configDir = mkdtempSync(join(tmpdir(), "rakazo-cli-sessions-"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
    const folder = join(configDir, "projects", "rakazo");
    mkdirSync(folder, { recursive: true });
    const chatWithSession = async () => {
      const chat = await provisionMessagingIdentity(system, {
        provider: "test",
        address: randomUUID(),
      });
      const { threadId } = chat;
      const thread = await system.thread.findUniqueOrThrow({ where: { id: threadId } });
      writeFileSync(join(folder, `${threadId}.jsonl`), "{}");
      saveSession(threadId, {
        id: threadId,
        chat: { threadId, generation: thread.historyCompactionGeneration },
        resumeAt: "entry",
        configDir,
        cwd: workingFolder(),
        savedAt: Date.now(),
      });
      return chat;
    };
    try {
      const [cleared, kept] = [await chatWithSession(), await chatWithSession()];
      const env = { deploymentModelConfigured: true, defaultProvider: CLAUDE_CODE_PROVIDER_ID };
      const deps = { prisma: db.prisma, jobs, cloudAgent: null, paymentWallet: null };
      const reconciler = createRunReconciler(
        { ...deps, events: { notify: async () => undefined } } as never,
        { reconcileCliSessions: cliSessionSweeper(env, db.prisma) },
      );
      const pass = () => runAsSystem("reconcile jobs", () => reconciler.reconcileOnce());
      await pass();
      expect(readdirSync(folder)).toHaveLength(2);

      await clearThread(system, cleared);
      await pass();
      await reconciler.stop();
      await vi.waitFor(() => expect(readdirSync(folder)).toEqual([`${kept.threadId}.jsonl`]));
    } finally {
      vi.unstubAllEnvs();
      rmSync(configDir, { recursive: true, force: true });
      await jobs.close();
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});
