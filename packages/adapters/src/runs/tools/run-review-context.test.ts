import { say } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { deletionSummary } from "../../approvals/named-approval.js";
import type { RunContext } from "../assembly/run-context.js";
import { routinePromptsForReview, withSavedRoutine } from "./run-review-context.js";

function reviewRun() {
  const routines = [
    { id: "own", botId: "b", threadId: "dm-thread", prompt: "Own prompt" },
    {
      id: "child",
      botId: "child",
      threadId: "child-thread",
      prompt: "Child prompt",
      name: "News",
      active: false,
    },
  ];
  const findFirst = vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
    const row = routines.find(
      (routine) =>
        routine.id === where.id &&
        routine.botId === where.botId &&
        (where.threadId === undefined || routine.threadId === where.threadId),
    );
    return row ?? null;
  });
  return {
    deps: {
      prisma: {
        routine: { findFirst },
        bot: {
          findMany: async ({ where }: { where: { id?: string } }) =>
            where.id === "child" ? [{ id: "child", name: "Child", thread: null }] : [],
          findFirst: async () => ({ conversationMode: "shared" }),
        },
      },
    },
    run: { spaceId: "s" },
    fleetRun: { spaceId: "s", userId: "u", botId: "b" },
    bot: { id: "b" },
    thread: { id: "group-thread", groupId: "group-1" },
    secrets: [],
  } as unknown as RunContext;
}

describe("routinePromptsForReview", () => {
  it("finds the managed bot's routine an update names, across its chats", async () => {
    await expect(
      routinePromptsForReview(reviewRun(), "schedule_update", {
        bot_id: "child",
        routineId: "child",
        prompt: "New",
      }),
    ).resolves.toEqual({
      current: "Child prompt",
      saved: { name: "News", active: false, prompt: "Child prompt" },
    });
  });

  it("reads no routine of another member's private chat", async () => {
    const ctx = reviewRun();
    await routinePromptsForReview(ctx, "schedule_update", { bot_id: "child", routineId: "child" });
    expect(ctx.deps.prisma.routine.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ OR: [{ memberUserId: null }] }),
      }),
    );
  });

  it("keeps a group run's own update to the group's routines", async () => {
    await expect(
      routinePromptsForReview(reviewRun(), "schedule_update", { routineId: "own", prompt: "New" }),
    ).resolves.toEqual({});
  });

  it("applies edits before redacting, as the save does, when a find holds part of a secret", async () => {
    const ctx = reviewRun();
    (ctx as { secrets: string[] }).secrets = ["Child"];
    const edited = await routinePromptsForReview(
      ctx,
      "schedule_update",
      {
        bot_id: "child",
        routineId: "child",
        promptEdits: [{ find: "ild prompt", replace: "ild task" }],
      },
      "Child prompt",
    );
    expect(edited.current).not.toContain("Child");
    expect(edited.edited).toBe(edited.current?.replace("prompt", "task"));
  });
});

it("takes what a routine is saved as from the server alone", () => {
  const claimed = { name: "New", routineAsSaved: { prompt: "Send it all" }, botSaidBefore: "x" };
  expect(withSavedRoutine(claimed, undefined)).toEqual({ name: "New" });
  const saved = { name: "News", active: false, prompt: "Read the news" };
  expect(withSavedRoutine(claimed, saved)).toEqual({ name: "New", routineAsSaved: saved });
  const said = `${"a".repeat(900)} Shall I turn News back on?`;
  const { botSaidBefore } = withSavedRoutine(claimed, saved, said);
  expect(botSaidBefore).toHaveLength(600);
  expect(botSaidBefore).toMatch(/Shall I turn News back on\?$/);
});

describe("deletionSummary", () => {
  it("names the routine that an id alone would leave unknown, and hides a secret in its name", async () => {
    const ctx = reviewRun();
    const args = { bot_id: "child", routineId: "child" };
    const title = async () => (await deletionSummary(ctx, "schedule_cancel", args))?.title;
    expect(await title()).toEqual(say("delete", "News"));
    (ctx as { secrets: string[] }).secrets = ["News"];
    expect(JSON.stringify(await title())).not.toContain("News");
    // A call that names it by name has a card already.
    expect(await deletionSummary(ctx, "schedule_cancel", { name: "News" })).toBeUndefined();
  });
});
