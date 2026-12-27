import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  bootstrapUserSpace,
  commitBotUpdate,
  createDb,
  createThreadMessage,
  createWorkspaceCalendarEntry,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { updateOwnBotFromTool } from "../../tools/fleet-tools.js";
import { personalContext } from "./personal-context.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
/** The assistant reads the core's database as its owner, past row-level security. */
const ownerUrl = process.env.DATABASE_MIGRATION_URL ?? url!;
const assistant = new URL("../../../../../personal/src/activity.ts", import.meta.url).href;
const googleCalendar = new URL("../../../../../personal/src/google-calendar.ts", import.meta.url)
  .href;
const personalFolder = fileURLToPath(new URL("../../../../../personal", import.meta.url));
const apiFolder = fileURLToPath(new URL("../../../../../apps/api", import.meta.url));

type Calendar = (from: number, to: number) => Promise<{ title: string; at: number }[]>;
type Core = {
  broken: { id: string; name: string; signedOut: boolean }[];
  messages: { text: string }[];
  runs: { title: string | null }[];
  memory: { content: string }[];
  upcoming: Upcoming[];
  nearby: Upcoming[];
  started: Upcoming[];
  runsMark?: string | null;
  google?: string[];
} | null;
type Upcoming = {
  id: string;
  at: number;
  end: number | null;
  titleFields: string[];
  placeIsText: boolean;
  values: string | null;
};
type Bot = "chief" | "helper" | "team";
type Kind = "own" | "group" | "channel" | "routine" | "stranger";

/**
 * The worker and the private assistant ship apart, and each decides on its own whose turn may read
 * the person's mail and schedule. Both answer one table here, on one database: the worker through
 * `personalContext`, the assistant through its real `readCore`, with `psql` standing in for Docker.
 */
describePostgres("whose turn reads the private notes (PostgreSQL)", () => {
  const { PATH } = process.env;
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let dir: string;
  let server: Server;
  let asked: number;
  let readCore: (root: string, code: string, account: string, run?: string) => Promise<Core>;
  let readCalendar: (root: string, code: string, account: string) => Calendar;
  let readGoogle: (
    root: string,
    code: string,
    account: string,
  ) => (from: number, to: number) => Promise<object>;
  let me: string;
  let other: string;
  let own: string;
  let shared: string;
  let bots: Record<Bot, string>;

  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    ({ readCore, readCalendar } = await import(assistant));
    ({ readGoogle } = await import(googleCalendar));
    dir = await mkdtemp(path.join(tmpdir(), "notes-"));
    await mkdir(path.join(dir, "rakazo-core"));
    await writeFile(path.join(dir, "rakazo-core/compose.yaml"), "");
    // The calendar comes from code run in the core's own API folder, the rest from psql.
    const api = `if [ "$4" = api ]; then shift 4; cd "${apiFolder}" && exec "$@"; fi`;
    const psql = `#!/bin/sh\n${api}\nfor last; do :; done\nexec psql -XqAt -v ON_ERROR_STOP=1 "$NOTES_DATABASE_URL" -c "$last"\n`;
    await writeFile(path.join(dir, "docker"), psql, { mode: 0o755 });
    process.env.PATH = `${dir}:${PATH}`;
    process.env.NOTES_DATABASE_URL = ownerUrl;
    server = createServer((_req, res) => {
      asked++;
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(path.join(dir, "context.sock"), resolve));
  });
  afterAll(async () => {
    process.env.PATH = PATH;
    delete process.env.NOTES_DATABASE_URL;
    server.close();
    await rm(dir, { recursive: true, force: true });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  const signup = async () => {
    const id = randomUUID();
    await system.user.create({ data: { id, name: "Fixture", email: `${id}@rakazo.test` } });
    return { id, ...(await bootstrapUserSpace(system, { id })) };
  };
  const join = async (spaceId: string, userId: string) => {
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
    const member = { organizationId, userId, role: "member", createdAt: new Date() };
    await system.member.createMany({ data: { id: randomUUID(), ...member }, skipDuplicates: true });
    // Joining the organization may already have added them to its default Space.
    const seat = { id: randomUUID(), spaceId, ...member };
    await system.spaceMember.createMany({ data: seat, skipDuplicates: true });
  };
  const makeBot = async (spaceId: string, name: string) => {
    const { id } = await system.bot.create({ data: { spaceId, userId: me, name, color: "blue" } });
    await system.thread.create({ data: { spaceId, userId: me, botId: id } });
    return id;
  };
  const choose = (mainBotId: string) =>
    system.user.update({ where: { id: me }, data: { mainBotId } });
  /** The person chose another member's bot, which then opens to all or only to those it names. */
  const chooseTheirs = async (access = "selected") => {
    await choose(bots.team);
    const data = { userId: other, access };
    await system.bot.update({ where: { id: bots.team }, data });
  };
  const chosen = async () => (await system.user.findUniqueOrThrow({ where: { id: me } })).mainBotId;
  const edit = (botId: string, data: { name: string } | { archivedAt: Date }) =>
    system.bot.update({ where: { id: botId }, data });
  /** A new name saved in the app, under row-level security as there. */
  const rename = async (botId: string, append?: Parameters<typeof commitBotUpdate>[1]) => {
    const { spaceId, thread } = await system.bot.findUniqueOrThrow({
      where: { id: botId },
      include: { thread: true },
    });
    const actor = { spaceId, userId: me };
    const target = { spaceId, threadId: thread!.id, botId, data: { name: "비서" } };
    const save = { prisma: db.prisma, notify: async () => {}, emitBotUpdated: true, ...target };
    await runAsTenant(actor, () => commitBotUpdate({ ...save, actor: actor as never }, append));
  };
  /** A new name the bot gives itself with its own tool. */
  const renameItself = async (botId: string) => {
    const { spaceId, thread } = await system.bot.findUniqueOrThrow({
      where: { id: botId },
      include: { thread: true },
    });
    const run = { id: randomUUID(), spaceId, userId: me, sourceMessageId: null };
    const deps = { prisma: db.prisma, events: { append: async () => {} } } as never;
    const own = { id: botId, name: "Chief" };
    const saved = await runAsTenant(run, () =>
      updateOwnBotFromTool(deps, run, thread!.id, own, { name: "비서" }, {} as never),
    );
    expect(saved).toMatchObject({ ok: true, name: "비서" });
  };

  beforeEach(async () => {
    const [mine, theirs] = [await signup(), await signup()];
    me = mine.id;
    other = theirs.id;
    own = mine.spaceId;
    shared = theirs.spaceId;
    await join(shared, me);
    bots = {
      chief: await makeBot(own, "Chief"),
      helper: await makeBot(own, "Helper"),
      team: await makeBot(shared, "Team"),
    };
  });

  /** Whether the worker asks for `bot`'s turn, and whether the assistant would answer it. */
  async function reads(name: Bot, kind: Kind = "own") {
    const where = { id: bots[name] };
    const bot = await system.bot.findUniqueOrThrow({ where, include: { thread: true } });
    const at = { spaceId: bot.spaceId, userId: me };
    const own = { ...at, botId: bot.id };
    let place: { groupId: string } | { externalConversationId: string } | undefined;
    if (kind === "group") {
      const data = { ...at, name: "Trip", members: { create: [{ botId: bot.id }] } };
      place = { groupId: (await system.chatGroup.create({ data })).id };
    }
    if (kind === "channel") {
      const key = { workspaceId: "T", externalKey: bot.id, conversationId: "C" };
      const data = { ...own, ...key, provider: "slack" };
      place = { externalConversationId: (await system.externalConversation.create({ data })).id };
    }
    const thread = place ? await system.thread.create({ data: { ...at, ...place } }) : bot.thread!;
    const authorUserId = kind === "stranger" ? other : me;
    const source = await system.message.create({
      data: { threadId: thread.id, seq: Date.now() % 1e9, role: "user", blocks: [], authorUserId },
    });
    const link = { ...own, threadId: thread.id };
    const task = await system.task.create({ data: { ...link, prompt: "Hi", status: "running" } });
    const trigger = kind === "routine" ? "routine" : "user";
    const run = await system.run.create({
      data: { ...link, taskId: task.id, sourceMessageId: source.id, status: "running", trigger },
    });
    asked = 0;
    const deps = { prisma: db.prisma, personalAssistantSocket: path.join(dir, "context.sock") };
    const records = {
      ...{ bot, thread, conversationThread: thread },
      ...{ messagingChannelRun: false, nonOwnerChatRun: kind === "stranger" },
    };
    const turn = {
      records,
      capabilities: { ownerStartedRun: trigger === "user" && kind !== "stranger" },
      prompt: {},
      connected: { context: { signal: new AbortController().signal } },
      ctx: { state: {} },
    };
    await personalContext({ deps, run, runId: run.id, secrets: [] } as never, turn as never);
    const answer = await readCore(path.join(dir, "personal"), personalFolder, me, run.id);
    return `${asked ? "asks" : "-"} ${answer ? "answers" : "-"}`;
  }

  const both = "asks answers";
  const neither = "- -";
  const cases: [string, () => Promise<unknown>, Partial<Record<Bot, string>>][] = [
    ["nothing chosen", async () => {}, { chief: both, helper: neither, team: neither }],
    [
      "Chief renamed before a new name kept it",
      () => edit(bots.chief, { name: "비서" }),
      { chief: neither, helper: neither },
    ],
    ["another bot chosen", () => choose(bots.helper), { chief: neither, helper: both }],
    [
      "the chosen bot archived",
      async () => {
        await choose(bots.helper);
        await edit(bots.helper, { archivedAt: new Date() });
      },
      { chief: both, helper: neither },
    ],
    [
      "the chosen bot's Space left",
      async () => {
        await choose(bots.team);
        await system.spaceMember.deleteMany({ where: { spaceId: shared, userId: me } });
      },
      { chief: both, team: neither },
    ],
    [
      "another member's open bot chosen",
      () => chooseTheirs("space"),
      { chief: neither, helper: neither, team: "asks -" },
    ],
    [
      "the chosen bot closed to the person",
      () => chooseTheirs(),
      { chief: both, helper: neither, team: neither },
    ],
    [
      "the chosen bot closed to others in its Space",
      async () => {
        await chooseTheirs();
        await system.botMember.create({
          data: { spaceId: shared, botId: bots.team, userId: me },
        });
      },
      { chief: neither, helper: neither, team: "asks -" },
    ],
    [
      "the chosen bot closed to all but the owners of its Space, as the person is",
      async () => {
        await chooseTheirs();
        const where = { spaceId: shared, userId: me };
        await system.spaceMember.updateMany({ where, data: { role: "owner" } });
      },
      { chief: neither, helper: neither, team: "asks -" },
    ],
    // Only the assistant knows who else is in a Space, and it answers nobody there.
    ["a shared Space's bot chosen", () => choose(bots.team), { chief: neither, team: "asks -" }],
    [
      "someone joining the chosen bot's Space",
      async () => {
        await choose(bots.helper);
        await join(own, other);
      },
      { chief: neither, helper: "asks -" },
    ],
  ];
  it.each(cases)("with %s", async (_case, change, expected) => {
    await change();
    const actual: Partial<Record<Bot, string>> = {};
    for (const name of Object.keys(expected) as Bot[]) actual[name] = await reads(name);
    expect(actual).toEqual(expected);
  });

  // A new name keeps the bot that read the notes until then, and hands them to no other.
  const renames: [string, () => Promise<unknown>, Bot, string, string, Bot | null][] = [
    ["Chief", async () => {}, "chief", both, both, "chief"],
    ["another bot", async () => {}, "helper", neither, neither, null],
    [
      "Chief once another is chosen",
      () => choose(bots.helper),
      "chief",
      neither,
      neither,
      "helper",
    ],
    ["the chosen bot", () => choose(bots.helper), "helper", both, both, "helper"],
    [
      "Chief once the chosen bot is archived",
      async () => {
        await choose(bots.helper);
        await edit(bots.helper, { archivedAt: new Date() });
      },
      ...(["chief", both, both, "chief"] as const),
    ],
    [
      "Chief once the chosen bot's Space is left",
      async () => {
        await choose(bots.team);
        await system.spaceMember.deleteMany({ where: { spaceId: shared, userId: me } });
      },
      ...(["chief", both, both, "chief"] as const),
    ],
    [
      "Chief when another of mine is in a shared Space",
      () => edit(bots.team, { name: "Chief" }),
      ...(["chief", both, both, "chief"] as const),
    ],
    [
      "a Chief in a shared Space when another reads the notes",
      () => edit(bots.team, { name: "Chief" }),
      ...(["team", "asks -", neither, null] as const),
    ],
    [
      "one of two Chiefs",
      () => edit(bots.helper, { name: "Chief" }),
      ...(["chief", both, neither, null] as const),
    ],
    [
      "Chief when an archived bot has that name too",
      async () => {
        await edit(bots.helper, { name: "Chief" });
        await edit(bots.helper, { archivedAt: new Date() });
      },
      ...(["chief", both, both, "chief"] as const),
    ],
    [
      "a Chief in a Space someone joined",
      () => join(own, other),
      ...(["chief", "asks -", neither, null] as const),
    ],
    [
      "a Chief in a Space of someone who left it",
      async () => {
        await edit(bots.chief, { name: "Old" });
        await edit(bots.team, { name: "Chief" });
        await system.spaceMember.deleteMany({ where: { spaceId: shared, userId: other } });
      },
      ...(["team", "asks -", neither, null] as const),
    ],
    [
      "a Chief in someone else's Space",
      async () => {
        await edit(bots.chief, { name: "Old" });
        await edit(bots.team, { name: "Chief" });
      },
      ...(["team", "asks -", neither, null] as const),
    ],
  ];
  it.each(
    renames.flatMap(([label, ...rest]) => [
      [`${label}, in the app`, rename, ...rest] as const,
      [`${label}, by the bot itself`, renameItself, ...rest] as const,
    ]),
  )("renaming %s", async (_case, renaming, setup, name, before, after, kept) => {
    await setup();
    await expect(reads(name)).resolves.toBe(before);
    await renaming(bots[name]);
    await expect(reads(name)).resolves.toBe(after);
    await expect(chosen()).resolves.toBe(kept && bots[kept]);
  });

  it("keeps no archived Chief, and none whose new name was not saved", async () => {
    const lost = async () => Promise.reject(new Error("not saved"));
    await expect(rename(bots.chief, lost)).rejects.toThrow("not saved");
    await expect(chosen()).resolves.toBeNull();
    await edit(bots.chief, { archivedAt: new Date() });
    await rename(bots.chief);
    await expect(chosen()).resolves.toBeNull();
  });

  it("leaves a choice saved while Chief is being renamed", async () => {
    let renamed: Promise<void> | undefined;
    await system.$transaction(async (tx) => {
      await tx.user.update({ where: { id: me }, data: { mainBotId: bots.helper } });
      renamed = rename(bots.chief);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await renamed;
    await expect(chosen()).resolves.toBe(bots.helper);
  });

  it("stays out of every turn of the chosen bot that is not the person's own chat", async () => {
    await choose(bots.helper);
    for (const kind of ["group", "channel", "routine", "stranger"] as const)
      await expect(reads("helper", kind), kind).resolves.toBe(neither);
  });

  it("reads the person's quiet hours, also once others are in their Space", async () => {
    const read = () => readCore(path.join(dir, "personal"), personalFolder, me);
    const hours = { quietHoursStart: 1380, quietHoursEnd: 420, timezone: "Asia/Seoul" };
    await system.user.update({ where: { id: me }, data: hours });
    const quiet = { start: 1380, end: 420, timezone: "Asia/Seoul" };
    const { timezone } = quiet;
    await expect(read()).resolves.toMatchObject({ quiet, timezone, messages: [] });
    await join(own, other);
    await expect(read()).resolves.toEqual({ quiet, timezone });
    const off = { quietHoursStart: null, quietHoursEnd: null };
    await system.user.update({ where: { id: me }, data: off });
    await expect(read()).resolves.toEqual({ quiet: null, timezone });
  });

  it("reads the person's own signed-out app accounts, and no other connection, as signed out", async () => {
    const add = async (displayName: string, more = {}) => {
      const row = { connectorId: "test", provider: "gmail", providerRef: "account" };
      const at = { spaceId: own, userId: me, status: "error" };
      const data = { ...at, ...row, displayName, ...more };
      return (await system.connection.create({ data })).id;
    };
    const id = await add("Gmail");
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: own } });
    await add("Working", { status: "connected" });
    await add("Reconnecting", { status: "pending" });
    await add("Removed", { status: "revoked" });
    await add("Never signed in", { providerRef: null });
    await add("Other Space", { spaceId: shared });
    await add("Other person", { userId: other });
    await add("Organization", { spaceId: null, userId: null, organizationId });
    const read = () => readCore(path.join(dir, "personal"), personalFolder, me);
    const broken = [{ id, name: "Gmail", signedOut: true }];
    await expect(read()).resolves.toMatchObject({ broken });
    await system.connection.update({ where: { id }, data: { status: "connected" } });
    await expect(read()).resolves.toMatchObject({ broken: [] });
  });

  it("reads what the core stored encrypted, beside older plain text, and no more than that", async () => {
    const read = async () => {
      const core = await readCore(path.join(dir, "personal"), personalFolder, me);
      return {
        texts: new Set(core!.messages.map(({ text }) => text)),
        titles: new Set(core!.runs.map(({ title }) => title)),
        memory: new Set(core!.memory.map(({ content }) => content)),
      };
    };
    const [plain, sealed] = [false, true].map((encryptContent) =>
      createDb(url!, { encryptContent }),
    );
    const at = { spaceId: own, userId: me };
    const chief = { ...at, botId: bots.chief };
    const chat = await system.thread.findUniqueOrThrow({ where: { botId: bots.chief } });
    await system.memoryDocument.deleteMany({ where: { userId: me } });
    let seq = 0;
    const store = async (core: typeof db, text: string, author = me, threadId = chat.id) => {
      const client = asSystem(core.prisma);
      const blocks = [
        { kind: "text", text },
        { kind: "text", text, shared: true },
      ];
      const from = { threadId, seq: ++seq, role: "user", authorUserId: author };
      const message = await client.message.create({ data: { ...from, blocks } });
      const link = { ...chief, threadId, status: "failed" };
      const task = await client.task.create({ data: { ...link, prompt: `${text} 일` } });
      await client.run.create({ data: { ...link, taskId: task.id, trigger: "user" } });
      return message.id;
    };
    const remember = (core: typeof db, content: string, userId = me, place = {}) =>
      asSystem(core.prisma).memoryDocument.create({
        data: { ...chief, userId, scope: "user", path: randomUUID(), content, ...place },
      });
    await store(plain!, "옛 글");
    await remember(plain!, "옛 기억");
    const id = await store(sealed!, "새 글");
    const first = await remember(sealed!, "새 기억");
    const stored = await system.$queryRaw`SELECT prompt FROM tasks WHERE "threadId" = ${chat.id}`;
    expect(stored).toContainEqual({ prompt: expect.stringMatching(/^rkz1:/) });
    const all = {
      texts: new Set(["새 글", "공유한 글: 새 글", "옛 글", "공유한 글: 옛 글"]),
      titles: new Set(["새 글 일", "옛 글 일"]),
      memory: new Set(["새 기억", "옛 기억"]),
    };
    await expect(read()).resolves.toEqual(all);
    // What the person may not have read for them stays out, sealed or not.
    const side = { ...at, memberUserId: me, sideChatOfMessageId: id };
    const { id: sideChat } = await system.thread.create({ data: side });
    for (const core of [plain!, sealed!]) {
      await store(core, "남의 글", other);
      await store(core, "곁가지", me, sideChat);
      await remember(core, "남의 기억", other);
    }
    const { texts, memory } = await read();
    expect({ texts, memory }).toEqual({ texts: all.texts, memory: all.memory });
    // An edited message replaces what was read before, and a deleted one is gone.
    const data = { blocks: [{ kind: "text", text: "고친 글" }] };
    await asSystem(sealed!.prisma).message.update({ where: { id }, data });
    const old = ["옛 글", "공유한 글: 옛 글"];
    await expect(read()).resolves.toMatchObject({ texts: new Set(["고친 글", ...old]) });
    await system.message.delete({ where: { id } });
    await expect(read()).resolves.toMatchObject({ texts: new Set(old) });
    // Text opens only in its own row and Space, and one that does not open keeps no other out.
    const copied = await remember(sealed!, "옮겨 적은 기억");
    const moved = await remember(sealed!, "다른 공간의 기억", me, { spaceId: shared, botId: null });
    const keyless = await remember(sealed!, "열쇠 없는 기억");
    const long = "긴 기억 ".repeat(1000);
    await remember(sealed!, long);
    await system.$executeRaw`UPDATE memory_documents SET content = (SELECT content FROM memory_documents WHERE id = ${first.id}) WHERE id = ${copied.id}`;
    await system.$executeRaw`UPDATE memory_documents SET "spaceId" = ${own} WHERE id = ${moved.id}`;
    await system.$executeRaw`UPDATE memory_documents SET content = 'rkz1:gone:aaaa' WHERE id = ${keyless.id}`;
    const opened = new Set(["새 기억", "옛 기억", long.slice(0, 900)]);
    await expect(read()).resolves.toMatchObject({ memory: opened });
    // Nor does a key that the configured master keys no longer unlock.
    await system.$executeRaw`INSERT INTO space_keys (id, "spaceId", version, "masterKeyId", "wrappedKey") SELECT 'locked', "spaceId", 0, 'gone', "wrappedKey" FROM space_keys WHERE "spaceId" = ${own}`;
    await system.$executeRaw`UPDATE memory_documents SET content = 'rkz1:locked:aaaa' WHERE id = ${keyless.id}`;
    const written = { where: { id: copied.id }, data: { content: "다시 쓴 기억" } };
    await asSystem(sealed!.prisma).memoryDocument.update(written);
    await expect(read()).resolves.toMatchObject({ memory: opened.add("다시 쓴 기억") });
    for (const core of [plain!, sealed!]) {
      await core.prisma.$disconnect();
      await core.pool.end();
    }
  });

  it("reads the day the calendar screen shows, encrypted and without the bots' routines", async () => {
    const [from, to] = [Date.parse("2026-12-23T15:00Z"), Date.parse("2026-12-24T15:00Z")];
    const read = () => readCalendar(path.join(dir, "personal"), personalFolder, me)(from, to);
    const sealed = createDb(url!, { encryptContent: true });
    const add = (title: string, startsAt: string, more = {}, spaceId = own) =>
      runAsTenant({ spaceId, userId: me }, () =>
        createWorkspaceCalendarEntry(sealed.prisma, { spaceId, userId: me } as never, {
          ...{ title, startsAt: new Date(startsAt).toISOString() },
          ...{ allDay: false, status: "planned" },
          ...more,
        }),
      );
    await add("치과", "2026-12-24T14:59Z");
    await add("휴가", "2026-12-23T15:00Z", { allDay: true, endsAt: "2026-12-24T15:00:00.000Z" });
    await add("출장", "2026-12-22T01:00Z", { endsAt: "2026-12-23T16:00:00.000Z" });
    await add("어제 끝난 일", "2026-12-23T10:00Z", { endsAt: "2026-12-23T15:00:00.000Z" });
    await add("내일", "2026-12-24T15:00Z");
    await add("취소", "2026-12-24T01:00Z", { status: "cancelled" });
    await add("남과 쓰는 공간", "2026-12-24T01:00Z", {}, shared);
    await sealed.prisma.$disconnect();
    await sealed.pool.end();
    const at = { spaceId: own, userId: me, botId: bots.chief };
    const soon = new Date("2026-12-24T02:00Z");
    await system.meetingSession.create({
      data: {
        ...at,
        ...{ provider: "test", platform: "zoom", status: "scheduled" },
        scheduledFor: soon,
        expiresAt: soon,
      },
    });
    const routine = { ...at, name: "뉴스", prompt: "뉴스", active: true, nextRunAt: soon };
    for (const cron of ["0 9 * * *", "@once"])
      await system.routine.create({ data: { ...routine, crons: [cron] } });
    const stored = await system.$queryRaw`
      select string_agg("values"::text, '') from collection_records where "spaceId" = ${own}`;
    expect(JSON.stringify(stored)).toMatch(/^(?!.*치과).*sealed/);
    await expect(read()).resolves.toEqual([
      {
        title: "출장",
        at: Date.parse("2026-12-22T01:00Z"),
        end: Date.parse("2026-12-23T16:00Z"),
        allDay: false,
      },
      { title: "휴가", at: from, end: to, allDay: true },
      { title: "회의", at: soon.getTime(), end: null, allDay: false, unnamed: true },
      { title: "치과", at: Date.parse("2026-12-24T14:59Z"), end: null, allDay: false },
    ]);
    await join(own, other);
    await expect(read()).resolves.toEqual([]);
  }, 30_000);

  it("knows whether a Google calendar is connected, and asks none when there is not", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = path.join(dir, "personal");
    const google = async () => (await readCore(root, personalFolder, me))?.google;
    const day = [Date.parse("2026-12-23T15:00Z"), Date.parse("2026-12-24T15:00Z")] as const;
    await expect(google()).resolves.toEqual([]);
    // 고정 코드가 본체의 함수를 부르지 못하면 경고를 남긴다.
    const read = readGoogle(root, personalFolder, me)(...day);
    await expect(read).resolves.toEqual({ events: [], missed: false });
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
    const endpoint = "https://calendarmcp.googleapis.com/mcp/v1";
    const server = { slug: "calendar", name: "캘린더", transport: "streamable_http", endpoint };
    await system.mcpServer.create({ data: { spaceId: shared, userId: me, ...server } });
    await expect(google()).resolves.toEqual([]);
    const data = { spaceId: own, userId: me, ...server };
    const { id, revision } = await system.mcpServer.create({ data });
    const known = [`${id}/${revision}`];
    await expect(google()).resolves.toEqual(known);
    // 연결은 그대로여도 조직이나 공간이 막으면 빠진다.
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: own } });
    const organization = (allowPersonalMcp: boolean) =>
      system.organization.update({ where: { id: organizationId }, data: { allowPersonalMcp } });
    await organization(false);
    await expect(google()).resolves.toEqual([]);
    await organization(true);
    await system.spacePolicy.create({ data: { spaceId: own, restrictTools: true } });
    await expect(google()).resolves.toEqual([]);
    const allowed = { allowedTools: [`mcp:${id}`] };
    await system.spacePolicy.update({ where: { spaceId: own }, data: allowed });
    await expect(google()).resolves.toEqual(known);
    await system.spacePolicy.delete({ where: { spaceId: own } });
  }, 60_000);

  it("reads only the person's own events that start within half an hour, sealed or plain", async () => {
    const read = async () => {
      const core = await readCore(path.join(dir, "personal"), personalFolder, me);
      return core?.upcoming?.map(({ titleFields, values, ...event }) => ({
        ...event,
        title: values && JSON.parse(values)[titleFields[0]!],
        names: titleFields.join(),
      }));
    };
    const now = Date.now();
    const at = (minutes: number) => new Date(now + minutes * 60_000);
    const cores = [false, true].map((encryptContent) => createDb(url!, { encryptContent }));
    const [plain, sealed] = cores.map((core) => asSystem(core.prisma));
    const add = async (title: string, minutes: number, more = {}, options = {}, spaceId = own) => {
      const actor = { spaceId, userId: me } as never;
      const event = { title, startsAt: at(minutes).toISOString(), allDay: false, ...more };
      const status = "planned";
      const input = { ...event, status } as never;
      return (await createWorkspaceCalendarEntry(sealed!, actor, input, options)).recordId!;
    };
    const dentist = await add("치과", 29, { endsAt: at(31).toISOString() });
    await add("시작한 회의", -1);
    await add("나중 회의", 32);
    await add("휴가", 10, { allDay: true });
    await add("남과 쓰는 공간", 10, {}, {}, shared);
    await add("남의 달력", 10, {}, { memberUserId: other });
    const removed = await add("지운 일정", 10);
    await system.collectionRecord.update({ where: { id: removed }, data: { archivedAt: at(0) } });
    // 이름 칸을 따로 정한 표에 암호화하지 않고 넣은 옛 일정.
    const fields = [
      { id: "memo", name: "메모", type: "text" },
      { id: "f1", name: "이름", type: "text", primary: true },
    ];
    const table = { spaceId: own, name: "모임", fields, views: [] };
    const { id: collectionId } = await system.collection.create({ data: table });
    const values = { memo: "회비", f1: "독서 모임" };
    const club = await plain!.collectionRecord.create({
      data: { spaceId: own, collectionId, values, startsAt: at(5) },
    });
    // The name comes from the same fields, in the same order, as on the calendar screen.
    const times = [
      { id: club.id, at: at(5).getTime(), end: null, placeIsText: true },
      { id: dentist, at: at(29).getTime(), end: at(31).getTime(), placeIsText: true },
    ] as const;
    const events = [
      { ...times[0], title: "독서 모임", names: "f1,title,name,memo,f1" },
      { ...times[1], title: "치과", names: "title,title,name,title,notes,location" },
    ];
    await expect(read()).resolves.toEqual(events);
    await system.$executeRaw`UPDATE collection_records SET "values" = '{"$sealed":"rkz1:gone:aaaa"}' WHERE id = ${club.id}`;
    await expect(read()).resolves.toEqual([{ ...events[0], title: null }, events[1]]);
    // As on the calendar, a field of another kind that took the place's id holds no place.
    const choice = [...fields, { id: "location", name: "분류", type: "select", options: [] }];
    await system.collection.update({ where: { id: collectionId }, data: { fields: choice } });
    await expect(read()).resolves.toMatchObject([{ placeIsText: false }, { placeIsText: true }]);
    await system.collection.update({ where: { id: collectionId }, data: { archivedAt: at(0) } });
    await expect(read()).resolves.toEqual([events[1]]);
    await join(own, other);
    await expect(read()).resolves.toBeUndefined();
    for (const core of cores) {
      await core.prisma.$disconnect();
      await core.pool.end();
    }
  }, 30_000);

  it("reads the events of the next seven days that overlap or are close, and no others", async () => {
    const now = Date.now();
    const at = (hours: number) => new Date(now + hours * 60 * 60_000);
    const table = async (spaceId: string, more = {}) => {
      const data = { spaceId, name: "일정", fields: [], views: [], ...more };
      return { spaceId, collectionId: (await system.collection.create({ data })).id };
    };
    const mine = await table(own);
    const add = (title: string, from: number, to: number | null, more = {}) => {
      const times = { startsAt: at(from), endsAt: to === null ? null : at(to) };
      const data = { ...mine, values: { title }, ...times, ...more };
      return system.collectionRecord.create({ data });
    };
    // 바로 앞이 아니라 그 앞의 긴 일정과 겹치는 것도 읽는다.
    await add("긴 일정", 24, 30);
    await add("안쪽", 25, 26);
    await add("뒤쪽", 28, 29);
    await add("맞닿음", 30, 31);
    await add("끝 없음", 48, null);
    await add("같은 시작", 48, 49);
    await add("끝 없는 하나", 52, null);
    await add("끝 없는 둘", 52, null);
    await add("혼자", 72, 73);
    await add("이어서", 73, 74);
    await add("6일 뒤 하나", 150, 152);
    await add("6일 뒤 둘", 151, 152);
    await add("시작한 일정", -1, 100);
    await add("방금 시작한 일정", -0.05, 1);
    await add("방금 시작했다가 지움", -0.05, 1, { archivedAt: at(0) });
    await add("방금 시작한 남의 표", -0.05, 1, await table(own, { memberUserId: other }));
    await add("종일", 24, 100, { allDay: true });
    await add("지움", 72, 73, { archivedAt: at(0) });
    await add("치운 표", 72, 73, await table(own, { archivedAt: at(0) }));
    await add("남의 표", 72, 73, await table(own, { memberUserId: other }));
    await add("남과 쓰는 공간", 72, 73, await table(shared));
    await add("7일 안", 167, 170);
    await add("7일 뒤", 169, 170);
    // 세 시간까지는 가깝고, 그보다 멀면 읽지 않는다.
    await add("세 시간 뒤", 77, 78);
    await add("네 시간 뒤", 82, 83);
    const read = async () => {
      const core = await readCore(path.join(dir, "personal"), personalFolder, me);
      return [core?.upcoming, core?.nearby, core?.started].map((rows) =>
        rows!.map(({ values }) => JSON.parse(values!).title),
      );
    };
    const [titles, close, started] = await read();
    expect(started).toEqual(["방금 시작한 일정"]);
    expect(titles?.slice(0, 3)).toEqual(["긴 일정", "안쪽", "뒤쪽"]);
    expect(titles?.slice(3, 5).sort()).toEqual(["같은 시작", "끝 없음"]);
    expect(titles?.slice(5)).toEqual(["6일 뒤 하나", "6일 뒤 둘"]);
    expect(close?.filter((title) => !title.startsWith("끝 없는"))).toEqual(
      ["맞닿음", "혼자", "이어서", "세 시간 뒤"], // 겹치지 않고 가깝기만 한 것은 따로 준다.
    );
    expect(close).toHaveLength(6);
    // 가까운 일정이 많아도 더 뒤에 겹치는 일정을 밀어내지 않는다. 모두 합쳐 61개까지다.
    for (let i = 0; i < 60; i++) await add("줄줄이", 90 + i, 90.5 + i);
    const [still, many] = await read();
    expect(still?.sort()).toEqual(titles?.sort());
    expect(many).toHaveLength(61 - titles!.length);
  }, 30_000);

  it("marks when a run in the person's own Space starts, waits or ends, and nothing else", async () => {
    const mark = async () =>
      (await readCore(path.join(dir, "personal"), personalFolder, me))!.runsMark;
    const add = async (name: Bot, trigger = "user") => {
      const botId = bots[name];
      const { spaceId, ...main } = await system.thread.findUniqueOrThrow({ where: { botId } });
      const at = { spaceId, userId: me };
      const chat = { ...at, helperBotId: botId };
      const { id } = trigger === "helper" ? await system.thread.create({ data: chat }) : main;
      const link = { ...at, botId, threadId: id };
      const task = await system.task.create({ data: { ...link, prompt: "Hi", status: "queued" } });
      return system.run.create({ data: { ...link, taskId: task.id, status: "queued", trigger } });
    };
    const set = (id: string, status: string) => {
      const completedAt = ["completed", "failed"].includes(status) ? new Date() : null;
      return system.run.update({ where: { id }, data: { status, completedAt } });
    };
    const seen = [await mark()];
    expect(seen).toEqual([null]);
    const changes = async (what: string, change: () => Promise<unknown>) => {
      await change();
      const next = await mark();
      expect(next, what).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      expect(seen, what).not.toContain(next);
      seen.push(next);
    };
    const same = async (what: string, change: () => Promise<unknown>) => {
      await change();
      expect(await mark(), what).toBe(seen.at(-1));
    };

    let first = "";
    let second = "";
    await changes("starts", async () => (first = (await add("chief", "routine")).id));
    await changes("another starts", async () => (second = (await add("helper")).id));
    // A lease renewed while it works, as every few seconds.
    await same("works", () => set(first, "running"));
    await changes("waits for an answer", () => set(first, "waiting_input"));
    await changes("is answered and asks again between two looks", async () => {
      const { threadId, botId } = await system.run.findUniqueOrThrow({ where: { id: first } });
      const blocks = [{ kind: "ask" as const, text: "And this?", status: "pending" as const }];
      await createThreadMessage(system, { threadId, role: "bot", botId, runId: first, blocks });
    });
    await changes("the other one ends", () => set(second, "failed"));
    await changes("asks for the computer", () => set(first, "waiting_takeover"));
    await changes("ends", () => set(first, "completed"));
    for (const status of ["completed", "failed", "waiting_input", "waiting_takeover"]) {
      await changes(`starts and is ${status} between two looks`, async () => {
        await set((await add("helper")).id, status);
      });
    }
    // One that ended without a time must not stand for the last one from then on.
    const timeless = (await add("helper")).id;
    await system.run.update({ where: { id: timeless }, data: { status: "failed" } });
    seen.push(await mark());
    await changes("ends after one without a time", async () => {
      await set((await add("chief", "routine")).id, "completed");
    });
    // What the phone's list may leave out still counts: a needless look is cheap, a missed one is not.
    await changes("works in a helper's chat", () => add("chief", "helper"));
    // Others are in that Space, so the assistant reads nothing there.
    await same("ends in a shared Space", async () => {
      await set((await add("team")).id, "completed");
    });
  });

  it("falls back to Chief on a core whose database has no choice yet", async () => {
    await choose(bots.helper);
    const column = (from: string, to: string) =>
      execFileSync("psql", [ownerUrl, "-c", `ALTER TABLE "user" RENAME "${from}" TO "${to}"`]);
    column("mainBotId", "added later");
    try {
      await expect(reads("chief")).resolves.toMatch(/ answers$/);
      await expect(reads("helper")).resolves.toMatch(/ -$/);
    } finally {
      column("added later", "mainBotId");
    }
  });
});
