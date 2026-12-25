import type { JobPublisher } from "@rakazo/adapter-kit";
import type { Actor, MessageBlock } from "@rakazo/contracts";
import {
  answerRunInput,
  createDb,
  createRepos,
  ensureMemberThread,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { restoreBotAndRoutines } from "../routines/routine-resume.js";
import { listSpaceRuns } from "./runs.js";
import { resolveThreadTarget } from "./thread-target.js";

type Ask = Extract<MessageBlock, { kind: "ask" }>;
type ThreadScope = { spaceId: string; userId: string; botId: string; threadId: string };

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("run activity (PostgreSQL)", () => {
  it("applies the chat filter before the recent limit", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const person = () =>
      runAsSystem("test fixture", () =>
        provisionMessagingIdentity(prisma, {
          provider: "fixture",
          address: `run-activity-${crypto.randomUUID()}`,
        }),
      );
    const [identity, other] = [await person(), await person()];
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
        const chats = { bots: [eligible.botId], groups: [] };
        const recent = await listSpaceRuns(prisma, actor, { filter: "recent", chats });
        expect(recent.map((run) => [run.runId, run.sideThreadId])).toEqual([
          [eligible.runId, undefined],
        ]);

        const message = await prisma.message.create({
          data: { threadId: eligible.threadId, seq: 0, role: "user", blocks: [] },
        });

        // A bot that switched to private chats hides its former shared chat's runs.
        await prisma.bot.update({
          where: { id: eligible.botId },
          data: { conversationMode: "private" },
        });
        const afterSwitch = await listSpaceRuns(prisma, actor, { filter: "recent", chats });
        expect(afterSwitch).toEqual([]);

        const { spaceId, userId } = actor;
        const answerBeside = async (
          { memberUserId = userId, temporaryUntil = null as Date | null, anchor = message.id },
          sequence: number,
        ) => {
          const side = { spaceId, userId: memberUserId, memberUserId, sideChatOfMessageId: anchor };
          // 남의 곁가지는 이 사람의 권한으로 만들 수 없다.
          const thread = await runAsSystem("someone's side chat", () =>
            prisma.thread.create({ data: { ...side, temporaryUntil } }),
          );
          const scope = { spaceId, userId: memberUserId, botId: eligible.botId };
          return runAsSystem("someone's side chat", async () => ({
            sideThreadId: thread.id,
            recent: (await saveIn({ ...scope, threadId: thread.id }, sequence)).id,
            active: (await saveIn({ ...scope, threadId: thread.id }, sequence, "queued")).id,
          }));
        };
        const shown = async (filter: "recent" | "active", sideChats = true) =>
          (await listSpaceRuns(prisma, actor, { filter, chats, sideChats })).map((run) => [
            run.runId,
            run.sideThreadId,
          ]);
        const beside = await answerBeside({}, 1);
        await answerBeside({ temporaryUntil: new Date() }, 2);
        await answerBeside({ memberUserId: other.userId }, 3);
        const mine = await ensureMemberThread(prisma, { spaceId, userId, botId: eligible.botId });
        const { id: myMessage } = await prisma.message.create({
          data: { threadId: mine, seq: 0, role: "user", blocks: [] },
        });
        const older = await answerBeside({ anchor: myMessage }, 3);
        const besideMine = await answerBeside({ anchor: myMessage }, 4);

        // 곁가지의 실행은 그 본 대화가 보일 때만, 어느 곁가지인지와 함께 보인다. 임시 대화와 남의 것은 뺀다.
        for (const filter of ["recent", "active"] as const)
          expect(await shown(filter)).toEqual([
            [besideMine[filter], besideMine.sideThreadId],
            [older[filter], older.sideThreadId],
          ]);
        // 곁가지를 모르는 옛 앱에는 전처럼 봇마다 마지막 하나만 준다.
        expect(await shown("recent", false)).toEqual([
          [besideMine.recent, besideMine.sideThreadId],
        ]);
        await prisma.bot.update({
          where: { id: eligible.botId },
          data: { conversationMode: "shared" },
        });
        // 본 대화의 마지막 실행과 곁가지의 마지막 실행이 따로 나온다.
        expect(await shown("recent")).toEqual([
          [beside.recent, beside.sideThreadId],
          [eligible.runId, undefined],
        ]);
        expect(await shown("active")).toEqual([[beside.active, beside.sideThreadId]]);
        // 옛 앱은 이 곁가지를 열 줄 모르고, 지난 답까지 새 답으로 알린다.
        expect(await shown("recent", false)).toEqual([[eligible.runId, undefined]]);
        expect(await shown("active", false)).toEqual([]);

        // 곁가지가 많아도 다른 봇의 대화를 최근 목록에서 밀어내지 않는다.
        for (let sequence = 40; sequence < 61; sequence += 1) await answerBeside({}, sequence);
        const everyChat = await listSpaceRuns(prisma, actor, { filter: "recent", sideChats: true });
        expect(everyChat.filter((run) => run.sideThreadId)).toHaveLength(20);
        expect(everyChat.filter((run) => !run.sideThreadId)).toHaveLength(20);

        // 보관하면 목록에서 빠져 폰이 지난 답을 잊는다. 되살린 뒤에는 새로 끝난 답만 알린다.
        const { runId, ...chat } = await saveRun(70);
        const bot = { where: { id: chat.botId } };
        const only = { filter: "recent" as const, chats: { bots: [chat.botId], groups: [] } };
        const alerts = async () =>
          (await listSpaceRuns(prisma, actor, only)).map((r) => [r.runId, r.notificationsEnabled]);
        expect(await alerts()).toEqual([[runId, false]]);
        await prisma.bot.update({ ...bot, data: { notifyOnFinish: true } });
        expect(await alerts()).toEqual([[runId, true]]);
        const archived = await prisma.bot.update({ ...bot, data: { archivedAt: new Date() } });
        expect(await alerts()).toEqual([]);
        const jobs = { enqueueIn: async () => {} } as unknown as JobPublisher;
        await restoreBotAndRoutines({ prisma, jobs }, actor, { ...archived, computer: null });
        expect(await alerts()).toEqual([[runId, false]]);
        const fresh = await saveIn({ spaceId, userId, ...chat }, 71);
        await prisma.run.update({ where: { id: fresh.id }, data: { completedAt: new Date() } });
        expect(await alerts()).toEqual([[fresh.id, true]]);
      });
    } finally {
      await runAsSystem("clean test fixture", async () => {
        await prisma.space.deleteMany({ where: { id: { in: [actor.spaceId, other.spaceId] } } });
        await prisma.user.deleteMany({ where: { id: { in: [actor.userId, other.userId] } } });
      });
      await pool.end();
    }
  });

  it("shows what a waiting run asks, then its own words without the answer", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const { spaceId, userId, botId, threadId } = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, {
        provider: "fixture",
        address: `run-question-${crypto.randomUUID()}`,
      }),
    );
    const actor: Actor = {
      spaceId,
      userId,
      email: "fixture@example.test",
      isDeploymentOwner: false,
    };
    const scope = { spaceId, userId, botId, threadId };
    let seq = 1000;
    try {
      await runAsTenant(actor, async () => {
        const wait = async (trigger: string, card: Omit<Ask, "kind" | "status">) => {
          const task = await prisma.task.create({
            data: { ...scope, prompt: "Plan the offsite", status: "waiting_input" },
          });
          const text = [{ kind: "text" as const, text: "Plan the **offsite**" }];
          const asked = await prisma.message.create({
            data: { threadId, seq: seq++, role: "user", blocks: text },
          });
          const run = await prisma.run.create({
            data: {
              ...scope,
              taskId: task.id,
              status: "waiting_input",
              trigger,
              sourceMessageId: trigger === "user" ? asked.id : null,
            },
          });
          const blocks = [{ kind: "ask" as const, status: "pending" as const, ...card }];
          const message = await prisma.message.create({
            data: { threadId, seq: seq++, role: "bot", botId, runId: run.id, blocks },
          });
          return { runId: run.id, messageId: message.id };
        };
        const shown = async ({ runId }: { runId: string }) =>
          (await listSpaceRuns(prisma, actor, { filter: "active", readQuestions: true })).find(
            (run) => run.runId === runId,
          )?.promptSnippet;
        const rooms = [
          { id: "choice-1", label: "Blue room" },
          { id: "choice-2", label: "Red room" },
        ];
        const answer = (card: { runId: string; messageId: string }) =>
          answerRunInput(prisma, {
            spaceId,
            threadId,
            ...card,
            answeredByUserId: userId,
            answer: "choice-1",
          });

        const ask = { text: "Which **room**?", preview: "Which room?", actions: rooms };
        const scheduled = await wait("routine", ask);
        expect(await shown(scheduled)).toBe("Which room?");
        expect(await answer(scheduled)).toBe(true);
        expect(await shown(scheduled)).toBe("Plan the offsite");

        const chat = await wait("user", ask);
        expect(await shown(chat)).toBe("Which room?");
        expect(await answer(chat)).toBe(true);
        expect(await shown(chat)).toBe("Plan the offsite");

        // 승인 카드의 제목에는 받는 사람이 있을 수 있어 카드에서만 보여 준다. 그래서 한 줄 글이 없다.
        const approval = await wait("user", {
          text: "Allow Send email → a@example.test?",
          approvalEffectId: "effect",
          actions: [
            { id: "allow", label: "Allow" },
            { id: "deny", label: "Deny" },
          ],
        });
        expect(await shown(approval)).toBe("Plan the offsite");
      });
    } finally {
      await runAsSystem("clean test fixture", async () => {
        await prisma.space.deleteMany({ where: { id: spaceId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      });
      await pool.end();
    }
  });
});
