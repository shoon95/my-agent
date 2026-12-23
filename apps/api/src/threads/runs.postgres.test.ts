import type { Actor } from "@rakazo/contracts";
import {
  createDb,
  createRepos,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { listSpaceRuns } from "./runs.js";
import { resolveThreadTarget } from "./thread-target.js";

type ThreadScope = { spaceId: string; userId: string; botId: string; threadId: string };

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("run activity (PostgreSQL)", () => {
  it("applies the chat filter before the recent limit", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const identity = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "fixture",
        address: `run-activity-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = { ...identity, email: "fixture@example.test", isDeploymentOwner: false };
    try {
      await runAsTenant(actor, async () => {
        const repos = createRepos(prisma);
        const saveIn = async (
          scope: ThreadScope,
          sequence: number,
          status: "completed" | "queued" = "completed",
        ) => {
          const task = await prisma.task.create({
            data: { ...scope, prompt: "Inspect the sample", status },
          });
          return prisma.run.create({
            data: {
              ...scope,
              taskId: task.id,
              status,
              trigger: "user",
              ...(status === "completed"
                ? { completedAt: new Date(Date.UTC(2026, 0, 1, 0, sequence)) }
                : {}),
            },
          });
        };
        const saveRun = async (sequence: number) => {
          const bot = await repos.createBot(actor, {
            name: `Sample bot ${sequence}`,
            description: "",
            instructions: "",
            notifyOnFinish: false,
          });
          const { threadId } = await resolveThreadTarget(prisma, actor, { botId: bot.id });
          const scope = { spaceId: actor.spaceId, userId: actor.userId, botId: bot.id, threadId };
          return { runId: (await saveIn(scope, sequence)).id, botId: bot.id, threadId };
        };
        const eligible = await saveRun(0);
        for (let sequence = 1; sequence <= 20; sequence += 1) await saveRun(sequence);
        const recent = await listSpaceRuns(prisma, actor, "recent", undefined, {
          bots: [eligible.botId],
          groups: [],
        });
        expect(recent.map((run) => run.runId)).toEqual([eligible.runId]);

        const message = await prisma.message.create({
          data: { threadId: eligible.threadId, seq: 0, role: "user", blocks: [] },
        });

        // A bot that switched to private chats hides its former shared chat's runs.
        await prisma.bot.update({
          where: { id: eligible.botId },
          data: { conversationMode: "private" },
        });
        const afterSwitch = await listSpaceRuns(prisma, actor, "recent", undefined, {
          bots: [eligible.botId],
          groups: [],
        });
        expect(afterSwitch).toEqual([]);

        // 곁가지 대화의 실행은 보이지만, 임시 대화의 실행은 물어본 말과 함께 숨긴다.
        const { spaceId, userId } = actor;
        const side = { spaceId, userId, memberUserId: userId, sideChatOfMessageId: message.id };
        const answerBeside = async (temporaryUntil: Date | null, sequence: number) => {
          const thread = await prisma.thread.create({ data: { ...side, temporaryUntil } });
          const scope = { spaceId, userId, botId: eligible.botId, threadId: thread.id };
          return {
            recent: (await saveIn(scope, sequence)).id,
            active: (await saveIn(scope, sequence, "queued")).id,
          };
        };
        const beside = await answerBeside(null, 1);
        await answerBeside(new Date(), 2);
        for (const filter of ["recent", "active"] as const) {
          const shown = await listSpaceRuns(prisma, actor, filter, undefined, {
            bots: [eligible.botId],
            groups: [],
          });
          expect(shown.map((run) => run.runId)).toEqual([beside[filter]]);
        }
      });
    } finally {
      await runAsSystem("clean test fixture", async () => {
        await prisma.space.delete({ where: { id: actor.spaceId } });
        await prisma.user.delete({ where: { id: actor.userId } });
      });
      await pool.end();
    }
  });
});
