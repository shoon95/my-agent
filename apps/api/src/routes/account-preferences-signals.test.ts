import { createRouterClient } from "@orpc/server";
import type { BackgroundJob } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import { accountPreferencesChangesScope } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { meDto } from "./shared.js";

vi.mock("./shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./shared.js")>();
  return {
    ...actual,
    meDto: vi.fn(async () => ({
      ticketBoardEnabled: true,
      userId: "user-1",
      email: "user@rakazo.test",
      name: "User",
      spaceId: "space-1",
      isDeploymentOwner: true,
      needsModel: false,
      defaultProvider: "openai",
      defaultModel: "gpt-4o",
      hostCredentialProvider: "local",
      hostCredentialSource: "env",
      computerHost: "docker",
      canChooseHostComputer: false,
      sandboxProvider: "docker",
      avatarStyle: "robot",
      billingEnabled: false,
      labs: [],
      botAvatarSet: "rakazo",
      timezone: null,
      locale: null,
    })),
  };
});

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "user@rakazo.test",
  isDeploymentOwner: true,
};

const unpausedSpace = { findUnique: async () => null };

describe("preferences realtime signals", () => {
  afterEach(() => vi.useRealTimers());

  it("signals account preferences when updating labs or locale", async () => {
    const publishSpaceChange = vi.fn(async () => {});
    const client = createRouterClient(
      createRouter({
        prisma: {
          space: unpausedSpace,
          $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
            fn({
              $queryRaw: vi.fn(async () => [{ labs: [] }]),
              user: { update: vi.fn(async () => ({ id: actor.userId })) },
            }),
          ),
          user: {
            update: vi.fn(async () => ({ id: actor.userId })),
          },
        },
        events: { publishSpaceChange },
      } as unknown as RouterDeps),
      { context: { actor } },
    );

    await client.preferences.update({
      labToggle: { feature: "board", enabled: true },
      locale: "fr",
    });

    expect(publishSpaceChange).toHaveBeenCalledExactlyOnceWith(
      accountPreferencesChangesScope(actor.userId),
      "preferences",
    );
  });

  it.each([
    ["a new end", { chatPreferences: { quietHours: { start: 1380, end: 420 } } }, "22:00"],
    ["a new time zone", { timezone: "Asia/Seoul" }, "22:00"],
    ["now, once turned off", { chatPreferences: { quietHours: null } }, "14:30"],
    ["nowhere for another setting", { chatPreferences: { notificationSounds: true } }, null],
    ["nowhere for a time zone alone", { timezone: "Asia/Tokyo" }, null],
  ] as const)("moves what quiet hours held to %s", async (_case, input, time) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T14:30:00Z") });
    const enqueue = vi.fn(async (_job: BackgroundJob) => undefined);
    const quietHours = time === "22:00" ? { start: 1380, end: 420 } : null;
    vi.mocked(meDto).mockImplementationOnce(async (...args) => ({
      ...(await vi.mocked(meDto)(...args)),
      timezone: "Asia/Seoul",
      chatPreferences: { composerModelPicker: null, streamReplies: null, quietHours },
    }));
    const client = createRouterClient(
      createRouter({
        prisma: {
          space: unpausedSpace,
          $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
            fn({ $queryRaw: async () => [], user: { findUnique: async () => null } }),
          user: { update: async () => ({ id: actor.userId }) },
        },
        events: { publishSpaceChange: async () => undefined },
        jobs: { enqueue },
      } as unknown as RouterDeps),
      { context: { actor } },
    );
    await client.preferences.update(input);
    expect(enqueue.mock.calls.map(([job]) => [job.name, job.availableAt?.toISOString()])).toEqual(
      time ? [["quiet-hours.end", `2026-12-22T${time}:00.000Z`]] : [],
    );
  });

  it("signals account preferences only when adoptTimezone sets a timezone", async () => {
    const publishSpaceChange = vi.fn(async () => {});
    const updateMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const client = createRouterClient(
      createRouter({
        prisma: {
          space: unpausedSpace,
          user: { updateMany },
        },
        events: { publishSpaceChange },
      } as unknown as RouterDeps),
      { context: { actor } },
    );

    await client.preferences.adoptTimezone({ timezone: "UTC" });
    expect(publishSpaceChange).toHaveBeenCalledExactlyOnceWith(
      accountPreferencesChangesScope(actor.userId),
      "preferences",
    );

    await client.preferences.adoptTimezone({ timezone: "America/New_York" });
    expect(publishSpaceChange).toHaveBeenCalledOnce();
  });
});
