import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunActivityRow, RunsListOutput } from "@rakazo/contracts";
import { teamChatAmbientPrompt } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  createPendingSteeringRun,
  createThreadMessage,
  STRATEGIC_INITIATIVE_NONCE_PREFIX,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

type App = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

process.env.WAKEUP_DRIVER = "memory";
process.env.SANDBOX_PROVIDER = "fake";
process.env.AGENT_RUNTIME = "scripted";

const hasDb = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
const describeRunsList = hasDb ? describe : describe.skip;

describeRunsList("runs.list activity tracker", () => {
  let app: App;
  let prisma: PrismaClient;
  let stop: () => Promise<void>;
  const stamp = Date.now();
  let dataDir = "";

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "rakazo-runs-list-"));
    const { createApp } = await import("@rakazo/api/app");
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
    });
    app = handles.app;
    prisma = asSystem(handles.prisma);
    stop = handles.stop;
  });

  afterAll(async () => {
    try {
      await stop?.();
    } finally {
      if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("lists active runs from two bots and keeps completed runs under recent", async () => {
    const cookie = await signup(app, `runs-${stamp}@rakazo.test`, "Runs User");
    const alpha = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Alpha",
      title: "Alpha",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    const beta = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Beta",
      title: "Beta",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    await rpc(app, cookie, "bots/update", { botId: beta.id, notifyOnFinish: false });

    await seedRun(prisma, alpha.id, "running", "alpha in flight");
    await seedRun(prisma, beta.id, "queued", "beta in flight");
    await seedRun(prisma, alpha.id, "completed", "alpha done");

    const active = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
      filter: "active",
    });
    expect(active.runs.map((run) => run.botName).sort()).toEqual(["Alpha", "Beta"]);
    expect(active.runs.find((run) => run.botName === "Beta")?.notificationsEnabled).toBe(false);
    expect(active.runs.some((run) => run.status === "completed")).toBe(false);

    const recent = await rpc<RunsListOutput>(app, cookie, "runs/list", { filter: "recent" });
    // 폰은 이 표시를 처음 받을 때 곁가지의 지난 답을 거른다.
    expect(recent.sideChats).toBeUndefined();
    const asked = { filter: "recent", sideChats: true };
    expect(await rpc(app, cookie, "runs/list", asked)).toMatchObject({ sideChats: true });
    expect(recent.runs.some((run) => run.botName === "Alpha" && run.status === "completed")).toBe(
      true,
    );
    expect(recent.runs.some((run) => run.botName === "Beta")).toBe(false);
  });

  it("carries the caller's own quiet hours for a phone that notifies from it", async () => {
    const cookie = await signup(app, `runs-quiet-${stamp}@rakazo.test`, "Quiet");
    const save = (chatPreferences: object, timezone?: string) =>
      rpc<object>(app, cookie, "preferences/update", { chatPreferences, timezone });
    const listed = async () => {
      const list = await rpc<RunsListOutput>(app, cookie, "runs/list", { filter: "active" });
      return list.quietHours;
    };
    expect(await listed()).toBeNull();
    const on = { quietHours: { start: 1380, end: 420 } };
    expect(await save(on, "Asia/Seoul")).toMatchObject({ chatPreferences: on });
    expect(await listed()).toEqual({ ...on.quietHours, timezone: "Asia/Seoul" });
    await expect(save({ quietHours: { start: 60, end: 60 } })).rejects.toThrow();
    // Another setting saved on its own leaves them as they are.
    await save({ notificationSounds: true });
    expect(await listed()).toEqual({ ...on.quietHours, timezone: "Asia/Seoul" });
    const off = { quietHours: null };
    expect(await save(off)).toMatchObject({ chatPreferences: off });
    expect(await listed()).toBeNull();
  });

  it("says which chats the caller has not read, for a phone that counts them", async () => {
    const cookie = await signup(app, `runs-unread-${stamp}@rakazo.test`, "Unread");
    const { id: botId } = await rpc<{ id: string }>(app, cookie, "bots/create", { name: "Bot" });
    const { id: runId, threadId } = await seedRun(prisma, botId, "completed", "Done");
    const unread = async () => {
      const list = await rpc<RunsListOutput>(app, cookie, "runs/list", { filter: "recent" });
      return list.runs.map((run) => run.unread);
    };
    expect(await unread()).toEqual([false]);
    const blocks = [{ kind: "text" as const, text: "Done" }];
    await createThreadMessage(prisma, { threadId, role: "bot", botId, runId, blocks });
    expect(await unread()).toEqual([true]);
    await rpc(app, cookie, "threads/markRead", { botId });
    expect(await unread()).toEqual([false]);
  });

  it("says whether a run's own answer or question was read, whatever came after it", async () => {
    const cookie = await signup(app, `runs-answer-${stamp}@rakazo.test`, "Answers");
    const { id: botId } = await rpc<{ id: string }>(app, cookie, "bots/create", { name: "Bot" });
    const run = await seedRun(prisma, botId, "completed", "First");
    const say = (runId: string, block: object) =>
      createThreadMessage(prisma, {
        threadId: run.threadId,
        role: "bot",
        botId,
        runId,
        blocks: [block as { kind: "text"; text: string }],
      });
    const listed = async (filter: string) => {
      const query = { filter, readQuestions: true };
      const { runs } = await rpc<RunsListOutput>(app, cookie, "runs/list", query);
      return runs.map(({ unread, read }) => ({ unread, read }));
    };
    await say(run.id, { kind: "text", text: "Done" });
    expect(await listed("recent")).toEqual([{ unread: true, read: false }]);
    await rpc(app, cookie, "threads/markRead", { botId });
    const next = await seedRun(prisma, botId, "waiting_input", "Second");
    const { seq } = await say(next.id, { kind: "ask", text: "Continue?", status: "pending" });
    expect(await listed("recent")).toEqual([{ unread: true, read: true }]);
    expect(await listed("active")).toEqual([{ unread: true, read: false }]);
    await rpc(app, cookie, "threads/markRead", { botId, displayedSeq: seq });
    expect(await listed("active")).toEqual([{ unread: false, read: true }]);
  });

  it("할 말 없이 조용히 끝난 작업은 읽은 것으로 알려, 폰이 시킨 말을 알림으로 띄우지 않는다", async () => {
    const cookie = await signup(app, `runs-silent-${stamp}@rakazo.test`, "Silent");
    const { id: botId } = await rpc<{ id: string }>(app, cookie, "bots/create", { name: "Bot" });
    const read = async () => {
      const { runs } = await rpc<RunsListOutput>(app, cookie, "runs/list", { filter: "recent" });
      return runs.map((run) => run.read);
    };
    const answered = await seedRun(prisma, botId, "completed", "날씨를 알려 줘");
    await createThreadMessage(prisma, {
      threadId: answered.threadId,
      role: "bot",
      botId,
      runId: answered.id,
      blocks: [{ kind: "text", text: "비가 와요" }],
    });
    expect(await read()).toEqual([false]);
    // 앞의 답은 아직 읽지 않았다.
    await seedRun(prisma, botId, "completed", "비가 올 때만 알려 줘");
    expect(await read()).toEqual([true]);
    await seedRun(prisma, botId, "failed", "비가 올 때만 알려 줘");
    expect(await read()).toEqual([undefined]);
  });

  it("keeps a snoozed chat's answers quiet on a phone, not its failures", async () => {
    const cookie = await signup(app, `runs-snoozed-${stamp}@rakazo.test`, "Snoozer");
    const { id: botId } = await rpc<{ id: string }>(app, cookie, "bots/create", { name: "Bot" });
    const { id, threadId } = await seedRun(prisma, botId, "completed", "Done");
    await createThreadMessage(prisma, { threadId, role: "bot", botId, runId: id, blocks: [] });
    const alerts = async () => {
      const { runs } = await rpc<RunsListOutput>(app, cookie, "runs/list", { filter: "recent" });
      return runs.map((row) => row.notificationsEnabled);
    };
    const snooze = (ms: number) =>
      prisma.threadRead.updateMany({
        where: { threadId },
        data: { snoozedUntil: new Date(Date.now() + ms) },
      });
    expect(await alerts()).toEqual([true]);
    await snooze(3_600_000);
    expect(await alerts()).toEqual([false]);
    await prisma.run.update({ where: { id }, data: { status: "failed" } });
    expect(await alerts()).toEqual([true]);
    await prisma.run.update({ where: { id }, data: { status: "completed" } });
    await snooze(-1_000);
    expect(await alerts()).toEqual([true]);
  });

  it("clears a waiting card once read and only resurfaces a new request", async () => {
    const cookie = await signup(app, `runs-read-${stamp}@rakazo.test`, "Reader");
    const { id: botId } = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Assistant",
    });
    const run = await seedRun(prisma, botId, "waiting_input", "Original task");
    const message = { threadId: run.threadId, role: "bot" as const, botId };
    const ask = () =>
      createThreadMessage(prisma, {
        ...message,
        runId: run.id,
        blocks: [{ kind: "ask", text: "Continue?", status: "pending" }],
      });
    const active = async () =>
      (
        await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", { filter: "active" })
      ).runs.map((row) => row.waitingMessageId);
    const read = (displayedSeq: number) =>
      rpc(app, cookie, "threads/markRead", { botId, displayedSeq });
    const first = await ask();
    await createThreadMessage(prisma, {
      ...message,
      blocks: [{ kind: "text", text: "Later reply" }],
    });
    expect(await active()).toEqual([first.id]);
    await read(first.seq);
    expect(await active()).toEqual([]);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe(
      "waiting_input",
    );
    await createThreadMessage(prisma, {
      ...message,
      blocks: [{ kind: "text", text: "Another update" }],
    });
    expect(await active()).toEqual([]);
    const next = await ask();
    await read(next.seq - 1);
    expect(await active()).toEqual([next.id]);
    await read(next.seq);
    expect(await active()).toEqual([]);
    const takeover = await seedRun(prisma, botId, "waiting_takeover", "Take over");
    const card = await createThreadMessage(prisma, {
      ...message,
      runId: takeover.id,
      blocks: [{ kind: "computer", state: "Needs you", text: "Sign in" }],
    });
    expect(await active()).toEqual([card.id]);
    await rpc(app, cookie, "threads/markRead", { botId });
    expect(await active()).toEqual([]);
  });

  it("gives an app that asks the member's read but unanswered questions, side chats' too", async () => {
    const cookie = await signup(app, `runs-asked-${stamp}@rakazo.test`, "Asked");
    const { id: botId } = await rpc<{ id: string }>(app, cookie, "bots/create", { name: "Asker" });
    const main = await prisma.thread.findUniqueOrThrow({ where: { botId } });
    const anchor = await createThreadMessage(prisma, {
      threadId: main.id,
      role: "user",
      blocks: [{ kind: "text", text: "Compare them" }],
    });
    const { id: sideThreadId } = await rpc<{ id: string }>(app, cookie, "threads/startSideChat", {
      botId,
      messageId: anchor.id,
    });
    const run = await seedRun(prisma, botId, "waiting_input", "Pick one", null, sideThreadId);
    await createThreadMessage(prisma, {
      threadId: sideThreadId,
      role: "bot",
      botId,
      runId: run.id,
      blocks: [{ kind: "ask", text: "Which one?", status: "pending" }],
    });
    const listed = async (input: object = {}) => {
      const query = { filter: "active", sideChats: true, ...input };
      const { runs } = await rpc<RunsListOutput>(app, cookie, "runs/list", query);
      return runs.map((row) => [row.runId, row.sideThreadId]);
    };
    const asked = { readQuestions: true };
    expect(await listed()).toEqual([[run.id, sideThreadId]]);
    expect(await listed(asked)).toEqual([[run.id, sideThreadId]]);
    await rpc(app, cookie, "threads/markRead", { botId, sideThreadId });
    expect(await listed()).toEqual([]);
    expect(await listed(asked)).toEqual([[run.id, sideThreadId]]);

    // Only the member a run works for can answer it, so having read someone else's settles it.
    await signup(app, `runs-asked-other-${stamp}@rakazo.test`, "Other");
    const other = await prisma.user.findFirstOrThrow({
      where: { email: `runs-asked-other-${stamp}@rakazo.test` },
    });
    await prisma.run.update({ where: { id: run.id }, data: { userId: other.id } });
    expect(await listed(asked)).toEqual([]);
    await prisma.run.update({
      where: { id: run.id },
      data: { userId: run.userId, status: "running" },
    });
    expect(await listed(asked)).toEqual([[run.id, sideThreadId]]);
    await prisma.run.update({ where: { id: run.id }, data: { status: "completed" } });
    expect(await listed(asked)).toEqual([]);
  });

  it("never returns runs from another workspace", async () => {
    const ownerCookie = await signup(app, `runs-owner-${stamp}@rakazo.test`, "Owner");
    const ownerBot = await rpc<{ id: string }>(app, ownerCookie, "bots/create", {
      name: "OwnerBot",
      title: "OwnerBot",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    await seedRun(prisma, ownerBot.id, "running", "owner active run");

    const intruderCookie = await signup(app, `runs-intruder-${stamp}@rakazo.test`, "Intruder");
    const active = await rpc<{ runs: RunActivityRow[] }>(app, intruderCookie, "runs/list", {
      filter: "active",
    });
    expect(active.runs).toEqual([]);
  });

  it("excludes archived bots from recent before applying the limit", async () => {
    const cookie = await signup(app, `runs-archived-${stamp}@rakazo.test`, "Archive User");
    const archivedBot = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Archived",
      title: "Archived",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    const visibleBot = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Visible",
      title: "Visible",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    await rpc(app, cookie, "bots/archive", { botId: archivedBot.id });
    const olderVisibleAt = new Date(Date.now() - 86_400_000);
    for (let i = 0; i < 21; i += 1) {
      await seedRun(
        prisma,
        archivedBot.id,
        "completed",
        `archived filler ${i}`,
        new Date(Date.now() - i * 1_000),
      );
    }
    await seedRun(prisma, visibleBot.id, "completed", "visible run", olderVisibleAt);

    const recent = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
      filter: "recent",
    });
    expect(recent.runs.some((run) => run.botName === "Archived")).toBe(false);
    expect(recent.runs.some((run) => run.botName === "Visible")).toBe(true);
    expect(recent.runs.length).toBe(1);
  });

  it("finds an older failure in a chat after 20 chats completed newer runs", async () => {
    const cookie = await signup(app, `runs-status-${stamp}@rakazo.test`, "Runs User");
    const failedAt = new Date("2026-01-01T00:00:00Z");
    const successes = [];
    for (let i = 20; i > 0; i -= 1) {
      const bot = await rpc<{ id: string }>(app, cookie, "bots/create", { name: `Worker ${i}` });
      const completedAt = new Date(failedAt.getTime() + i * 1_000);
      successes.push(await seedRun(prisma, bot.id, "completed", `success ${i}`, completedAt));
    }
    const failure = await seedRun(prisma, successes[0]!.botId, "failed", "older failure", failedAt);

    const recent = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
      filter: "recent",
    });
    expect(recent.runs.map((run) => run.runId)).toEqual(successes.map((run) => run.id));

    const failed = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
      filter: "recent",
      status: "failed",
    });
    expect(failed.runs.map((run) => run.runId)).toEqual([failure.id]);

    const active = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
      filter: "active",
      status: "failed",
    });
    expect(active.runs).toEqual([]);
  });

  it("lists each chat's latest finished run, so a busy chat leaves room for the rest", async () => {
    const cookie = await signup(app, `runs-busy-${stamp}@rakazo.test`, "Busy User");
    const busy = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Busy",
      title: "Busy",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    const quiet = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Quiet",
      title: "Quiet",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    const now = Date.now();
    await seedRun(prisma, quiet.id, "completed", "quiet run", new Date(now - 86_400_000));
    for (let i = 0; i < 21; i += 1) {
      // Bridged team-chat conversations get their own threads but are still the bot's chat.
      const thread = await bridgedThread(prisma, busy.id, `busy-${stamp}-${i}`);
      await seedRun(
        prisma,
        busy.id,
        "completed",
        `busy ${i}`,
        new Date(now - i * 1_000),
        thread.id,
      );
    }

    const recent = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
      filter: "recent",
    });
    expect(recent.runs.map((run) => [run.botName, run.promptSnippet])).toEqual([
      ["Busy", "busy 0"],
      ["Quiet", "quiet run"],
    ]);
  });

  it("returns legacy labels alongside structured agent messages", async () => {
    const cookie = await signup(app, `runs-message-${stamp}@rakazo.test`, "Runs User");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Worker",
      title: "Worker",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    for (const source of [
      {
        name: "Maya",
        text: " first\n second ",
        intent: "request",
        kind: "request",
        label: "Maya asked: first second",
      },
      { name: " ", text: "", intent: "result", kind: "update", label: "Update from Another agent" },
      null,
    ]) {
      const run = await seedRun(prisma, bot.id, "running", "[bot] private internal wake prompt");
      const message = source
        ? await createThreadMessage(prisma, {
            threadId: run.threadId,
            role: "user",
            blocks: [
              {
                kind: "bot_message_received",
                fromBotId: "peer",
                fromBotName: source.name,
                text: source.text,
                intent: source.intent as "request" | "result",
              },
            ],
          })
        : null;
      await prisma.run.update({
        where: { id: run.id },
        data: { trigger: "bot_message", sourceMessageId: message?.id ?? null },
      });
      const active = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
        filter: "active",
      });
      const row = active.runs.find((row) => row.runId === run.id);
      expect(row?.promptSnippet).toBe(source?.label ?? "Message from another agent");
      expect(row?.agentMessage).toEqual(
        source
          ? {
              fromBotName: source.name.trim(),
              kind: source.kind,
              text: source.text.replace(/\s+/g, " ").trim(),
            }
          : { kind: "unknown" },
      );
    }
  });

  it("봇에게만 한 지시는 보이지 않고, 일하는 중에 보낸 말로 이어진 작업은 그 말을 보여 준다", async () => {
    const cookie = await signup(app, `runs-words-${stamp}@rakazo.test`, "Runs User");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", { name: "Worker" });
    const own = "가격이 내리면 알려 줘";
    const watched = await seedRun(
      prisma,
      bot.id,
      "running",
      `${own}\n\nThis run was started because something you watch changed (price).`,
    );
    await prisma.task.update({
      where: { id: watched.taskId },
      data: { routinePromptLength: own.length },
    });
    await prisma.run.update({ where: { id: watched.id }, data: { trigger: "routine" } });
    const shown = async (runId: string | null) => {
      const { runs } = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
        filter: "active",
      });
      return runs.find((run) => run.runId === runId)?.promptSnippet;
    };
    expect(await shown(watched.id)).toBe(own);

    // 자동 실행이 도는 동안 보낸 말은 그 일이 끝나기를 기다렸다가 새 작업이 된다.
    await rpc(app, cookie, "threads/send", { botId: bot.id, text: "표를 하나 더 붙여 줘" });
    await prisma.run.update({
      where: { id: watched.id },
      data: { status: "completed", completedAt: new Date() },
    });
    const { spaceId, threadId } = watched;
    const next = await prisma.$transaction((tx) =>
      createPendingSteeringRun(tx, { spaceId, threadId, botId: bot.id }),
    );
    expect(await shown(next)).toBe("표를 하나 더 붙여 줘");

    const checkIn = await seedRun(prisma, bot.id, "running", "Daily check-in on unfinished work.");
    await prisma.run.update({
      where: { id: checkIn.id },
      data: {
        trigger: "routine",
        clientNonce: `${STRATEGIC_INITIATIVE_NONCE_PREFIX}:${bot.id}:20000`,
      },
    });
    expect(await shown(checkIn.id)).toBe("");
  });

  it("팀 채팅에서 시작한 작업은 봇이 읽는 지시 대신 받은 말을 보여 준다", async () => {
    const cookie = await signup(app, `runs-team-${stamp}@rakazo.test`, "Runs User");
    const bot = await rpc<{ id: string }>(app, cookie, "bots/create", { name: "Worker" });
    const thread = await bridgedThread(prisma, bot.id, `team-${stamp}`);
    const content = "배포는 언제 해요?";
    const prompt = teamChatAmbientPrompt({
      provider: "slack",
      channelId: "C1",
      rules: "Answer briefly",
      messages: [{ senderName: "지우", senderId: "U1", content }],
    });
    const run = await seedRun(prisma, bot.id, "running", prompt, null, thread.id);
    const source = await createThreadMessage(prisma, {
      threadId: thread.id,
      role: "user",
      blocks: [{ kind: "text", text: prompt }],
    });
    await prisma.run.update({
      where: { id: run.id },
      data: { trigger: "messaging", sourceMessageId: source.id },
    });
    await prisma.externalMessage.create({
      data: {
        externalConversationId: thread.externalConversationId!,
        providerEventId: "event",
        senderId: "U1",
        senderName: "지우",
        content,
        status: "running",
        runId: run.id,
      },
    });
    const { runs } = await rpc<RunsListOutput>(app, cookie, "runs/list", { filter: "active" });
    expect(runs.map((row) => row.promptSnippet)).toEqual([content]);
  });

  it("returns group runs with groupId for navigation", async () => {
    const cookie = await signup(app, `runs-group-${stamp}@rakazo.test`, "Group User");
    const botA = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Worker",
      title: "Worker",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    const botB = await rpc<{ id: string }>(app, cookie, "bots/create", {
      name: "Helper",
      title: "Helper",
      description: "",
      instructions: "",
      notifyOnFinish: true,
    });
    const group = await rpc<{ id: string }>(app, cookie, "groups/create", {
      name: "Ops",
      botIds: [botA.id, botB.id],
    });
    const groupThread = await prisma.thread.findUniqueOrThrow({ where: { groupId: group.id } });
    const task = await prisma.task.create({
      data: {
        spaceId: groupThread.spaceId,
        userId: groupThread.userId,
        botId: botA.id,
        threadId: groupThread.id,
        prompt: "group task in flight",
        status: "running",
      },
    });
    await prisma.run.create({
      data: {
        spaceId: groupThread.spaceId,
        userId: groupThread.userId,
        botId: botA.id,
        threadId: groupThread.id,
        taskId: task.id,
        status: "running",
        trigger: "user",
      },
    });

    const active = await rpc<{ runs: RunActivityRow[] }>(app, cookie, "runs/list", {
      filter: "active",
    });
    const groupRun = active.runs.find((run) => run.groupId === group.id);
    expect(groupRun).toBeTruthy();
    expect(groupRun?.agentMessage).toBeNull();
    expect(groupRun?.groupName).toBe("Ops");
    expect(groupRun?.botId).toBe(botA.id);
  });
});

async function seedRun(
  prisma: PrismaClient,
  botId: string,
  status: RunActivityRow["status"],
  prompt: string,
  completedAt?: Date | null,
  threadId?: string,
) {
  const thread = await prisma.thread.findUniqueOrThrow({
    where: threadId ? { id: threadId } : { botId },
  });
  const task = await prisma.task.create({
    data: {
      spaceId: thread.spaceId,
      userId: thread.userId,
      botId,
      threadId: thread.id,
      prompt,
      status,
    },
  });
  return prisma.run.create({
    data: {
      spaceId: thread.spaceId,
      userId: thread.userId,
      botId,
      threadId: thread.id,
      taskId: task.id,
      status,
      trigger: "user",
      completedAt:
        status === "completed" || status === "failed" ? (completedAt ?? new Date()) : null,
    },
  });
}

async function signup(app: App, email: string, name: string) {
  const response = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:5173" },
    body: JSON.stringify({ email, password: "test-password-123", name }),
  });
  expect(response.status).toBeLessThan(400);
  return sessionCookieHeader(response);
}

async function rpc<T>(app: App, cookie: string, proc: string, body: unknown = {}): Promise<T> {
  const res = await raw(app, cookie, proc, body);
  const text = await res.text();
  const parsed = JSON.parse(text) as { json?: T; error?: { message?: string } };
  if (res.status >= 400 || parsed.error) {
    throw new Error(`${proc} ${res.status}: ${parsed.error?.message ?? text}`);
  }
  return parsed.json as T;
}

async function raw(app: App, cookie: string, proc: string, body: unknown) {
  return app.request(`/rpc/${proc}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
      origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({ json: body }),
  });
}

async function bridgedThread(prisma: PrismaClient, botId: string, externalKey: string) {
  const direct = await prisma.thread.findUniqueOrThrow({ where: { botId } });
  const conversation = await prisma.externalConversation.create({
    data: {
      provider: "team-chat",
      workspaceId: "workspace",
      externalKey,
      conversationId: externalKey,
      spaceId: direct.spaceId,
      botId,
      userId: direct.userId,
      thread: { create: { spaceId: direct.spaceId, userId: direct.userId } },
    },
    include: { thread: true },
  });
  return conversation.thread!;
}
