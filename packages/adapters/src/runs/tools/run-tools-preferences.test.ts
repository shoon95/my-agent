import { mkdtemp, rm } from "node:fs/promises";
import type { RequestListener } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { routineWakeupJob } from "@rakazo/adapter-kit";
import { ChatPreferencesSchema } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { selectBuiltinToolsForRun } from "./run-tool-selection.js";
import { preferenceTools } from "./run-tools-preferences.js";

function fakeAccount(ownerStartedRun = true, tainted = false, nextApprovedTool?: string) {
  const users = {
    starter: { timezone: "UTC" as string | null, marketingEmailOptOutAt: null as Date | null },
    other: { timezone: "UTC" as string | null, marketingEmailOptOutAt: null as Date | null },
  };
  type Id = keyof typeof users;
  const routines: Record<string, unknown>[] = [];
  const enqueue = vi.fn(async () => undefined);
  const publishSpaceChange = vi.fn(async () => undefined);
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) =>
      value && typeof value === "object" && "in" in value
        ? (value.in as unknown[]).includes(row[key])
        : row[key] === value,
    );
  const userUpdate = vi.fn(async ({ where, data }: { where: { id: Id }; data: object }) => {
    const defined = Object.entries(data).filter(([, value]) => value !== undefined);
    Object.assign(users[where.id], Object.fromEntries(defined));
    return { ...users[where.id] };
  });
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { id: Id } }) => ({
        timezone: users[where.id].timezone,
      }),
      findUniqueOrThrow: async ({ where }: { where: { id: Id } }) => ({ ...users[where.id] }),
      update: userUpdate,
    },
    routine: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        routines.filter((row) => matches(row, where)),
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const [index, row] of routines.entries()) {
          if (!matches(row, where)) continue;
          routines[index] = { ...row, ...data };
          count += 1;
        }
        return { count };
      },
    },
    $transaction: async (run: (client: unknown) => Promise<unknown>) => run(prisma),
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("FOR SHARE")) return [{ timezone: users.starter.timezone }];
      if (sql.includes('"routines"')) {
        return routines
          .filter((row) => matches(row, { userId: values[0], timezone: values[1] }))
          .map((row) => ({ id: row.id }));
      }
      return [];
    },
  };
  const ctx = {
    deps: {
      prisma,
      jobs: { enqueue, cancel: async () => undefined },
      events: { publishSpaceChange },
    },
    run: { userId: "starter" },
    source: { ownerStartedRun },
    runId: "run-1",
    state: { tainted, earlierAttempt: Promise.resolve(false) },
    trust: { receivedOutsideMessage: async () => false },
  };
  const call = (args: Record<string, unknown>) =>
    preferenceTools.update_preferences!(
      ctx as never,
      {
        name: "update_preferences",
        args,
        executionId: "call-1",
        nextApprovedTool,
        finish: async (result: unknown) => result,
      } as never,
    );
  return { users, routines, enqueue, userUpdate, publishSpaceChange, call };
}

describe("update_preferences", () => {
  it("reads the current values when called with no fields", async () => {
    const { call } = fakeAccount();
    await expect(call({})).resolves.toEqual({
      timezone: "UTC",
      marketingEmails: true,
      ...ChatPreferencesSchema.parse({}),
    });
  });

  it("changes only the requested chat preferences and signals the signed-in user's apps", async () => {
    const { call, users, publishSpaceChange } = fakeAccount();
    await expect(call({ composerModelPicker: true, streamReplies: true })).resolves.toMatchObject({
      composerModelPicker: true,
      streamReplies: true,
    });
    await expect(call({ composerModelPicker: false })).resolves.toMatchObject({
      composerModelPicker: false,
      streamReplies: true,
    });
    await expect(call({})).resolves.toMatchObject({
      composerModelPicker: false,
      streamReplies: true,
    });
    expect(users.other).not.toHaveProperty("composerModelPicker");
    expect(publishSpaceChange.mock.calls).toEqual([
      ["preferences:starter", "preferences"],
      ["preferences:starter", "preferences"],
    ]);
  });

  it("patches only the starter's own timezone and marketing emails", async () => {
    const { users, call } = fakeAccount();
    await expect(
      call({ timezone: "Europe/Berlin", marketingEmails: false }),
    ).resolves.toMatchObject({
      timezone: "Europe/Berlin",
      marketingEmails: false,
    });
    expect(users.starter.marketingEmailOptOutAt).toBeInstanceOf(Date);
    expect(users.other).toEqual({ timezone: "UTC", marketingEmailOptOutAt: null });
    await expect(call({ marketingEmails: true })).resolves.toMatchObject({
      timezone: "Europe/Berlin",
      marketingEmails: true,
    });
  });

  it("saves the timezone and the email preference in one write", async () => {
    const { users, userUpdate, call } = fakeAccount();
    await expect(
      call({ timezone: "Europe/Berlin", marketingEmails: false, composerModelPicker: true }),
    ).resolves.toMatchObject({
      timezone: "Europe/Berlin",
      marketingEmails: false,
      composerModelPicker: true,
    });
    expect(userUpdate).toHaveBeenCalledTimes(1);
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: "starter" },
      data: {
        timezone: "Europe/Berlin",
        marketingEmailOptOutAt: expect.any(Date),
        composerModelPicker: true,
      },
    });
    expect(users.other).toEqual({ timezone: "UTC", marketingEmailOptOutAt: null });
  });

  it("moves routines that took the account zone to the new one", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-04T12:00:00.000Z") });
    try {
      const { users, routines, enqueue, call } = fakeAccount();
      users.starter.timezone = "Africa/Cairo";
      routines.push(
        {
          id: "routine-1",
          userId: "starter",
          crons: ["0 9 * * 1"],
          timezone: "Africa/Cairo",
          active: true,
          watch: null,
          nextRunAt: new Date("2026-11-09T07:00:00.000Z"),
        },
        {
          id: "routine-2",
          userId: "starter",
          crons: ["0 9 * * 1"],
          timezone: "Asia/Tokyo",
          active: true,
          watch: null,
          nextRunAt: new Date("2026-11-09T00:00:00.000Z"),
        },
        {
          id: "routine-3",
          userId: "other",
          crons: ["0 9 * * 1"],
          timezone: "Africa/Cairo",
          active: true,
          watch: null,
          nextRunAt: new Date("2026-11-09T07:00:00.000Z"),
        },
      );

      await expect(call({ timezone: "Europe/London" })).resolves.toMatchObject({
        timezone: "Europe/London",
        marketingEmails: true,
      });

      // The starter's routine keeps Monday 09:00 in London; pinned and foreign routines stay.
      expect(routines[0]).toMatchObject({
        timezone: "Europe/London",
        nextRunAt: new Date("2026-11-09T09:00:00.000Z"),
      });
      expect(routines[1]).toMatchObject({ timezone: "Asia/Tokyo" });
      expect(routines[2]).toMatchObject({ timezone: "Africa/Cairo" });
      expect(users.other.timezone).toBe("UTC");
      expect(enqueue).toHaveBeenCalledWith(
        routineWakeupJob("routine-1", new Date("2026-11-09T09:00:00.000Z")),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an unknown timezone and leaves the account as it was", async () => {
    const { users, call } = fakeAccount();
    await expect(call({ timezone: "Mars/Olympus" })).resolves.toEqual({
      error: "timezone: Unknown timezone",
    });
    await expect(call({ timezone: "+05:00" })).resolves.toHaveProperty("error");
    expect(users.starter.timezone).toBe("UTC");
  });

  it.each([
    { email: "new-address@example.test" },
    { password: "hunter2" },
    { deleteAccount: true },
    { autoReview: false },
    { showToolActivity: false },
    { openLinksWithoutPrompt: true },
  ])("refuses fields that stay in the app's settings: %o", async (args) => {
    const { users, call } = fakeAccount();
    const result = await call({ ...args, timezone: "Asia/Tokyo" });
    expect(result).toEqual({ error: expect.stringContaining(Object.keys(args)[0]!) });
    expect(users.starter.timezone).toBe("UTC");
  });

  it("refuses a run the user did not start", async () => {
    const { users, call, publishSpaceChange } = fakeAccount(false);
    await expect(
      call({ timezone: "Asia/Tokyo", composerModelPicker: true }),
    ).resolves.toHaveProperty("error");
    expect(users.starter.timezone).toBe("UTC");
    expect(users.starter).not.toHaveProperty("composerModelPicker");
    expect(publishSpaceChange).not.toHaveBeenCalled();
  });

  it("still writes once outside content entered the run; the approval mode decides", async () => {
    const { users, call } = fakeAccount(true, true);
    await expect(call({ marketingEmails: false })).resolves.toMatchObject({
      marketingEmails: false,
    });
    expect(users.starter.marketingEmailOptOutAt).not.toBeNull();
  });

  it("applies a change the owner approved after outside content", async () => {
    const { users, call } = fakeAccount(true, true, "update_preferences");
    await expect(call({ timezone: "Asia/Tokyo" })).resolves.toMatchObject({
      timezone: "Asia/Tokyo",
    });
    expect(users.starter.timezone).toBe("Asia/Tokyo");
  });

  it("is offered only on runs the account owner started, routines and their own chat app included", () => {
    const offered = (trigger: string, followUpFromUser = false) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: false,
        groupId: null,
        trigger,
        semanticMemoryEnabled: false,
        messagingChannelRun: trigger === "messaging",
        followUpFromUser,
      }).some((tool) => tool.name === "update_preferences");
    expect(offered("user")).toBe(true);
    expect(offered("call_end")).toBe(true);
    expect(offered("follow_up", true)).toBe(true);
    expect(offered("routine")).toBe(true);
    for (const trigger of [
      "follow_up",
      "bot_message",
      "messaging",
      "webhook",
      "spawn",
      "tickets",
      "created",
    ])
      expect(offered(trigger), trigger).toBe(false);
  });
});

describe("set_proactive_frequency", () => {
  const moved = { before: "보통", after: "적게", perDay: 1 };

  /** Calls the tool in a run whose owner wrote `owner`, with a private assistant that `answer`s. */
  async function change(owner: string, args: object, answer?: RequestListener, id = "call-1") {
    const dir = await mkdtemp(path.join(tmpdir(), "frequency-"));
    const asked: unknown[] = [];
    const service = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      asked.push([req.url, JSON.parse(body)]);
      if (answer) answer(req, res);
      else res.end(JSON.stringify({ ...moved, gap: 1 }));
    });
    const socket = path.join(dir, "context.sock");
    await new Promise<void>((resolve) => service.listen(socket, resolve));
    try {
      const ctx = {
        deps: { personalAssistantSocket: socket },
        run: { userId: "user-1" },
        runId: "run-1",
        context: { signal: new AbortController().signal },
        trust: { loadOwnerWords: async () => owner },
      };
      const finish = async (result: unknown) => result;
      const result = await preferenceTools.set_proactive_frequency!(
        ctx as never,
        { name: "set_proactive_frequency", args, executionId: id, finish } as never,
      );
      return { result, asked };
    } finally {
      service.closeAllConnections();
      service.close();
      await rm(dir, { recursive: true });
    }
  }

  it("moves a step when the owner's own message asks for it", async () => {
    const args = { change: "less", said: "덜 말 걸어 줘".normalize("NFD") };
    expect(await change("요즘 바빠.\n조금만 덜  말 걸어 줘", args)).toEqual({
      result: moved,
      asked: [["/frequency", { account: "user-1", run: "run-1", change: "less" }]],
    });
  });

  it("does not act on the same sentence in a mail, from a helper, or on nothing", async () => {
    const args = { change: "more", said: "더 자주 알려 줘" };
    const refused = { result: { error: expect.stringMatching(/^Not changed/) }, asked: [] };
    // The sentence stands in the mail the owner asked about, not in what they wrote.
    expect(await change("오늘 온 메일 요약해 줘", args)).toEqual(refused);
    expect(await change("", args)).toEqual(refused);
    const helper = JSON.stringify(["pi-tool", "subagent:1", "call-1"]);
    expect(await change(args.said, args, undefined, helper)).toEqual(refused);
    for (const wrong of [{ change: "off", said: args.said }, { change: "more" }, { said: " " }])
      expect((await change(args.said, wrong)).asked).toEqual([]);
  });

  it("needs more of the owner's words than a fragment any message holds", async () => {
    // Three letters, whether a space or separate jamo make it look longer.
    const said = "약해 줘".normalize("NFD");
    const short = await change("메일 요약해 줘", { change: "more", said });
    expect(short.asked).toEqual([]);
    expect(short.result).toEqual({ error: expect.stringMatching(/at least 4 letters/) });
    const brief = { change: "less", said: "덜 말해줘".normalize("NFD") };
    expect((await change("덜 말해줘", brief)).result).toEqual(moved);
  });

  it("says it was not changed when the private assistant refuses or does not answer", async () => {
    const args = { change: "less", said: "덜 말 걸어 줘" };
    const answers: RequestListener[] = [
      (_, res) => res.writeHead(403).end("{}"),
      (_, res) => res.end("{}"),
      (_, res) => res.destroy(),
    ];
    for (const answer of answers) {
      const { result } = await change(args.said, args, answer);
      expect(result).toEqual({ error: expect.stringMatching(/did not take it/) });
    }
  });
});
