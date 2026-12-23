import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  endPersonLink,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { FakeSandboxProvider } from "../providers/computer/fake/fake-sandbox.js";
import { createRunExecutor } from "../runs/executor/executor.js";
import { ScriptedAgentRuntime } from "../runtime/scripted-runtime.js";
import { EncryptedSecretStore } from "../secrets/secrets.js";
import { LocalAgentHomeStore } from "../storage/home.js";

const url = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;

describe.skipIf(!url)("asking a connected person through a bot (PostgreSQL)", () => {
  type Person = Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  const DAY = 24 * 60 * 60 * 1000;
  const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
  const wanted = { person: "Bea", from_day: inDays(2), days: 3, minutes: 60 };
  const realtime = new InMemoryRealtimeFanout();
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let dataDir: string;
  let [ann, bea, cee]: Person[] = [];
  /** 연결의 번호. 봇이 보는 글 어디에도 없어야 한다. */
  let links: { bea: string; cee: string };
  /** 봇이 부르는 것과, 봇이 받은 요청과 결과. */
  let asks: Record<string, unknown>[];
  let seen: { request: AgentRunRequest; results: unknown[] }[];

  const execute = (runId: string) => {
    const runtime = {
      describe: () => ({
        ...new ScriptedAgentRuntime().describe(),
        capabilities: { streaming: true, compaction: false, tools: true, scripted: false },
      }),
      abort: async () => undefined,
      async *run(request: AgentRunRequest) {
        const turn = { request, results: [] as unknown[] };
        seen.push(turn);
        for (const [index, args] of asks.entries()) {
          const result = await request.executeTool!("request_shared_time", args, `call-${index}`);
          turn.results.push(result);
          if ((result as { terminate?: boolean } | null)?.terminate) return;
        }
        yield { type: "done" as const, text: "Done." };
      },
    };
    const executor = createRunExecutor({
      prisma: db.prisma,
      events: createThreadEvents(db.prisma, realtime),
      realtime,
      jobs: { enqueue: vi.fn(), enqueueIn: vi.fn(), cancel: vi.fn(), close: vi.fn() },
      sandbox: new FakeSandboxProvider(),
      runtime,
      home: new LocalAgentHomeStore(dataDir),
      memory: { read: async () => ({ documents: [] }) },
      memoryProviders: { resolve: async () => null },
      secretStore: new EncryptedSecretStore("fake-fixture-encryption-key"),
      secrets: [],
      deploymentModelKey: "fake-fixture-model-key",
      deploymentModelConfigured: true,
      deploymentLabs: ["calendar"],
      dataDir,
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    return runAsTenant(ann!, () => executor.continueRun(runId, "test-worker"));
  };
  /** 앤이 자기 봇에게 말하고, 봇이 `calls`를 부른다. */
  const say = async (
    calls: Record<string, unknown>[],
    more: { trigger?: "messaging"; authorUserId?: undefined } = {},
  ) => {
    asks = calls;
    seen = [];
    const sent = await runAsTenant(ann!, () =>
      createThreadEvents(db.prisma, realtime).sendUserMessage({
        spaceId: ann!.spaceId,
        threadId: ann!.threadId,
        botId: ann!.botId,
        userId: ann!.userId,
        authorUserId: ann!.userId,
        blocks: [{ kind: "text", text: "Find an hour with Bea" }],
        prompt: "Find an hour with Bea",
        trigger: "user",
        ...more,
      }),
    );
    await execute(sent.runId!);
    return sent.runId!;
  };
  const card = async (runId: string) => {
    const messages = await system.message.findMany({ where: { runId, role: "bot" } });
    const asked = messages.flatMap(({ id, blocks }) =>
      (blocks as MessageBlock[]).flatMap((block) => (block.kind === "ask" ? [{ id, block }] : [])),
    );
    return asked.at(-1);
  };
  const press = async (runId: string, answer: "allow" | "deny" | "always") => {
    const { id, block } = (await card(runId))!;
    const answered = await runAsTenant(ann!, () =>
      createThreadEvents(db.prisma, realtime).answerRunInput({
        spaceId: ann!.spaceId,
        threadId: ann!.threadId,
        runId,
        messageId: id,
        approvalEffectId: block.approvalEffectId,
        answeredByUserId: ann!.userId,
        answer,
      }),
    );
    if (answered) await execute(runId);
    return answered;
  };
  /** 상대에게 간 부탁. */
  const sent = () =>
    system.personMatch.findMany({
      where: { requesterId: ann!.userId },
      select: { recipientId: true, fromDay: true, days: true, minutes: true },
    });
  const offered = async (more?: Parameters<typeof say>[1]) => {
    await say([], more);
    return JSON.stringify(seen[0]!.request.tools).includes("request_shared_time");
  };
  const connect = async (other: Person, label: string) => {
    const [userAId, userBId] = [ann!.userId, other.userId].sort() as [string, string];
    const hours = { days: [0, 1, 2, 3, 4, 5, 6], startMinute: 0, endMinute: 1440, timeZone: "UTC" };
    const { id } = await system.personLink.create({
      data: {
        ...{ userAId, userBId, inviterId: ann!.userId, status: "active" },
        sides: {
          create: [
            { userId: ann!.userId, spaceId: ann!.spaceId, label, ...hours },
            { userId: other.userId, spaceId: other.spaceId, label: "Ann", ...hours },
          ],
        },
      },
    });
    return id;
  };
  /** 앤이 연결에 정한 것을 바꾼다. */
  const side = (linkId: string, data: Prisma.PersonLinkSideUpdateInput) =>
    system.personLinkSide.update({
      where: { linkId_userId: { linkId, userId: ann!.userId } },
      data,
    });
  const label = (linkId: string, name: string) => side(linkId, { label: name });
  /** 시간이 흐른 것처럼, 승인에 적힌 부탁을 바꾼다. */
  const rewrite = async (runId: string, change: object) => {
    const { id, request } = await system.externalEffect.findFirstOrThrow({ where: { runId } });
    const data = { request: { ...(request as object), ...change } };
    await system.externalEffect.update({ where: { id }, data });
  };
  /** 다른 사람이 앤의 공간에 들어온다. */
  const shareSpace = async () => {
    const { organizationId } = await system.space.findUniqueOrThrow({
      where: { id: ann!.spaceId },
    });
    const joined = { organizationId, userId: cee!.userId, role: "member", createdAt: new Date() };
    return system.member.create({ data: { id: randomUUID(), ...joined } });
  };

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    dataDir = await mkdtemp(join(tmpdir(), "rakazo-shared-time-"));
    await system.deploymentSettings.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        defaultModelProvider: "openrouter",
        defaultModelId: "openai/gpt-4o",
      },
      update: { defaultModelProvider: "openrouter", defaultModelId: "openai/gpt-4o" },
    });
  });
  beforeEach(async () => {
    const person = () =>
      runAsSystem("test fixture", () =>
        provisionMessagingIdentity(db.prisma, { provider: "test", address: `ask-${randomUUID()}` }),
      );
    [ann, bea, cee] = [await person(), await person(), await person()];
    links = { bea: await connect(bea, "Bea"), cee: await connect(cee, "Cee") };
  });
  afterEach(async () => {
    const people = [ann!, bea!, cee!];
    const [users, spaces] = [people.map((who) => who.userId), people.map((who) => who.spaceId)];
    await system.messagingIdentity.deleteMany({ where: { userId: { in: users } } });
    await system.organization.deleteMany({ where: { id: { in: spaces } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
  });
  afterAll(async () => {
    await system.deploymentSettings.update({
      where: { id: "default" },
      data: { defaultModelProvider: null, defaultModelId: null },
    });
    await db.prisma.$disconnect();
    await db.pool.end();
    await rm(dataDir, { recursive: true, force: true });
  });

  it.each(["ask", "auto", "never"])(
    "waits for the press in %s mode, whatever rule was saved, and sends exactly what the card said",
    async (mode) => {
      const preference = { enabled: mode === "auto", skipApprovals: mode === "never" };
      const rule = {
        effect: "always_allow",
        matchKind: "tool",
        matchValue: "request_shared_time",
      };
      const { userId, spaceId } = ann!;
      await system.userActionAutoReviewPreference.create({ data: { userId, ...preference } });
      await system.actionAutoReviewPreference.create({ data: { userId, spaceId, ...preference } });
      await system.userActionApprovalRule.create({ data: { userId, ...rule } });
      await system.actionApprovalRule.create({
        data: { spaceId, createdByUserId: userId, ...rule },
      });

      // 봇이 번호를 넣어 불러도 이름으로 찾은 사람에게만 간다.
      const runId = await say([{ ...wanted, person: " bea ", connection: links.cee }]);
      const { block } = (await card(runId))!;
      expect(block).toMatchObject({ text: "Ask Bea for a shared time?", status: "pending" });
      expect(block.detail).toContain(`${wanted.from_day} – `);
      expect(block.detail).toContain(`${inDays(4)} (UTC)\nMeeting length: 60 minutes`);
      expect(block.detail).toContain("Days and hours you show them: Every day 00:00–24:00");
      expect(block.detail).not.toContain("guess most of your schedule");
      expect(block.actions!.map(({ id }) => id)).toEqual(["allow", "deny"]);
      expect(await press(runId, "always")).toBe(false);
      expect(await sent()).toEqual([]);

      // 이어 가는 봇이 다른 사람을 대도 누른 카드대로 간다.
      asks = [{ ...wanted, person: "Cee" }];
      expect(await press(runId, "allow")).toBe(true);
      const { person: _, from_day: fromDay, ...rest } = wanted;
      expect(await sent()).toEqual([{ recipientId: bea!.userId, fromDay, ...rest }]);
      expect(seen.at(-1)!.results).toEqual([expect.objectContaining({ sent: true })]);
      expect(seen.at(-1)!.request.prompt).toContain('"person":"Bea"');
      expect(seen.at(-1)!.request.prompt).not.toContain('"told"');
      for (const { request, results } of seen)
        for (const id of [links.bea, links.cee, bea!.userId])
          expect(JSON.stringify([request, results])).not.toContain(id);
    },
  );

  it("warns when the request tells much, and sends nothing when turned down", async () => {
    const monday = [2, 3, 4, 5, 6, 7, 8]
      .map(inDays)
      .find((day) => new Date(day).getUTCDay() === 1)!;
    const hours = { startMinute: 540, endMinute: 1110, timeZone: "America/Los_Angeles" };
    await side(links.bea, { label: "비 아", days: [3, 1], ...hours });
    // 맥에서 온 한글은 자모로 나뉘어 있다.
    const person = "비  아".normalize("NFD");
    const runId = await say([{ person, from_day: monday, days: 1, minutes: 120 }]);
    const { block } = (await card(runId))!;
    expect(block.text).toBe("Ask 비 아 for a shared time?");
    expect(block.detail!.split("\n")).toEqual([
      "There is little time to choose from, so they could guess most of your schedule then.",
      "They may see a few times when your calendar is free.",
      "If you declined their request in the last two days, they will be able to tell.",
      `Date: Mon ${monday} (America/Los_Angeles)`,
      "Meeting length: 120 minutes",
      "Days and hours you show them: Mon, Wed 09:00–18:30 (America/Los_Angeles)",
    ]);
    expect(await press(runId, "deny")).toBe(true);
    expect(await sent()).toEqual([]);
  });

  it("shows no card when the name or the days cannot be right", async () => {
    // 초대를 받기만 하고 내가 아직 확인하지 않은 사람은 이어진 사람이 아니다.
    const cees = { where: { id: links.cee } };
    await system.personLink.update({ ...cees, data: { status: "pending" } });
    // 하루만 찾는데 그 요일은 보여 주지 않는다.
    const day = new Date(wanted.from_day).getUTCDay();
    await side(links.bea, { days: [0, 1, 2, 3, 4, 5, 6].filter((other) => other !== day) });
    const first = await say([
      { ...wanted, days: 1 },
      { ...wanted, person: "Cee" },
      { ...wanted, minutes: 45 },
      { ...wanted, from_day: inDays(40) },
    ]);
    expect(seen[0]!.results).toEqual([
      { error: expect.stringContaining("no time to meet") },
      { error: expect.stringContaining("not someone the user is connected to") },
      { error: expect.stringContaining("30, 60, 90 or 120") },
      { error: expect.stringContaining("too far ahead") },
    ]);
    // 부르지 않은 사람의 이름은 알려 주지 않는다.
    expect(JSON.stringify(seen[0]!.results)).not.toContain("Bea");
    await system.personLink.update({ ...cees, data: { status: "active" } });
    await label(links.cee, "BEA");
    const second = await say([wanted]);
    expect(seen[0]!.results).toEqual([{ error: expect.stringContaining("More than one") }]);
    expect([await card(first), await card(second)]).toEqual([undefined, undefined]);
  });

  it.each([
    [
      "the name moved to someone else",
      () => label(links.bea, "B").then(() => label(links.cee, "Bea")),
      "not someone the user is connected to",
    ],
    [
      "someone else got the same name",
      () => label(links.cee, "BEA"),
      "More than one connected person",
    ],
    [
      "the last connection ended",
      async () => {
        for (const id of Object.values(links))
          await endPersonLink(db.prisma, ann!.userId, id, false);
      },
      "not someone the user is connected to",
    ],
    [
      "someone else joined the space",
      async () => {
        // 봇이 그 자리에서 또 불러도 새 카드는 뜨지 않는다.
        asks = [wanted, { ...wanted, person: "Cee" }];
        await shareSpace();
      },
      "nobody but the user can read",
    ],
    [
      "the user shows other hours",
      () => side(links.bea, { startMinute: 540 }),
      "changed the days or hours",
    ],
    [
      "the days went by",
      (runId: string) => rewrite(runId, { from_day: inDays(-9) }),
      "days are over",
    ],
    [
      "little time was left, which the card did not say,",
      (runId: string) => rewrite(runId, { days: 1, minutes: 120 }),
      "guess most of the user's schedule",
    ],
  ])("sends to nobody if %s before the press", async (_, change, told) => {
    const runId = await say([wanted]);
    await change(runId);
    expect(await press(runId, "allow")).toBe(true);
    expect(await sent()).toEqual([]);
    expect(seen.at(-1)!.results).toEqual(
      asks.map(() => ({ error: expect.stringContaining(told) })),
    );
    expect(JSON.stringify(seen.at(-1)!.results)).not.toMatch(/Bea|BEA|Cee/);
    const run = await system.run.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe("completed");
  });

  it.each([
    ["the hours", { startMinute: 540 }, "changed the days or hours"],
    ["the name", { label: "B" }, "not someone the user is connected to"],
  ])(
    "sends to nobody if %s change while the request waits to be saved",
    async (_, change, told) => {
      const runId = await say([wanted]);
      let pressed: Promise<boolean> | undefined;
      // 설정을 저장하는 앱처럼 연결을 먼저 잠그고, 부탁이 그 잠금에서 기다릴 때 저장을 끝낸다.
      await system.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM person_links WHERE id = ${links.bea} FOR UPDATE`;
          const linkId_userId = { linkId: links.bea, userId: ann!.userId };
          await tx.personLinkSide.update({ where: { linkId_userId }, data: change });
          pressed = press(runId, "allow");
          await vi.waitFor(
            async () => {
              const waiting = await system.$queryRaw<unknown[]>`
              SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
              AND wait_event_type = 'Lock' AND query LIKE '%person_links%'`;
              expect(waiting).toHaveLength(1);
            },
            { timeout: 20_000, interval: 50 },
          );
        },
        { timeout: 30_000 },
      );
      expect(await pressed).toBe(true);
      expect(await sent()).toEqual([]);
      expect(seen.at(-1)!.results).toEqual([{ error: expect.stringContaining(told) }]);
    },
  );

  it("answers the same whoever has the unfinished request", async () => {
    const waiting = async (from: Person, to: Person) => {
      await system.personMatch.deleteMany({ where: { linkId: links.bea } });
      const expiresAt = new Date(Date.now() + DAY);
      const { from_day: fromDay, days, minutes } = wanted;
      await system.personMatch.create({
        data: {
          ...{ linkId: links.bea, requesterId: from.userId, recipientId: to.userId },
          ...{ fromDay, days, minutes, expiresAt, sentAt: new Date() },
          // 거절한 것도 봇에게는 끝나지 않은 부탁과 같다.
          status: from === ann ? "declined" : "sent",
        },
      });
      await press(await say([wanted]), "allow");
      return seen.at(-1)!.results;
    };
    const mine = await waiting(ann!, bea!);
    expect(mine).toEqual([{ error: expect.stringContaining("unfinished request") }]);
    expect(await waiting(bea!, ann!)).toEqual(mine);
  });

  it("is offered only where the owner is alone with their bot and has someone to ask", async () => {
    expect(await offered()).toBe(true);
    expect(await offered({ trigger: "messaging" })).toBe(false);
    expect(await offered({ authorUserId: undefined })).toBe(false);
    const { userId } = ann!;
    const member = await shareSpace();
    expect(await offered()).toBe(false);
    await system.member.delete({ where: { id: member.id } });
    expect(await offered()).toBe(true);
    for (const id of Object.values(links)) await endPersonLink(db.prisma, userId, id, false);
    expect(await offered()).toBe(false);
    // 보이지 않아도 이름을 알아 부르면 거절한다.
    await say([wanted]);
    expect(seen[0]!.results).toEqual([{ error: expect.stringContaining("not available") }]);
  });
});
