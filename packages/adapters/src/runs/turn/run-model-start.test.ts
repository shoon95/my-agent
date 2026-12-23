import { expect, it, vi } from "vitest";
import { aiRecipient } from "../../models/ai-consent.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { runModelBackups, startRunModel } from "./run-model-start.js";

it("starts on the authorized organization key without hosted model access", async () => {
  const load = vi.fn(async () => "fixture-organization-key");
  const deps = {
    prisma: {
      organizationModelConnection: {
        findFirst: async () => ({ secretId: "fixture", ciphertext: "sealed" }),
      },
      spaceMember: {
        findUnique: async () => ({
          member: { role: "member", organization: { modelCredits: null, billing: null } },
        }),
      },
    },
    secretStore: { load },
    billingEnabled: true,
  } as unknown as ExecutorDeps;
  const run = { id: "run", userId: "user", spaceId: "space", modelPinned: false };
  const backups = runModelBackups(deps, run, {}, false, vi.fn(), true);
  const result = await startRunModel(
    deps,
    run,
    {
      provider: "openai",
      id: "fixture-model",
      credential: null,
      thinkingLevel: null,
      connectionId: "organization:shared",
    },
    undefined,
    backups,
    vi.fn(),
  );
  expect(result.start?.resolved).toMatchObject({
    apiKey: "fixture-organization-key",
    billing: "organization",
  });
  await expect(backups.load()).resolves.toEqual([]);
});

it("fails a removed organization selection before reading saved personal backups", async () => {
  const findPersonalChoices = vi
    .fn()
    .mockResolvedValue([{ provider: "openai", modelId: "fixture-backup", position: 1 }]);
  const deps = {
    prisma: {
      organizationModelConnection: { findFirst: async () => null },
      userModelRoleChoice: { findMany: findPersonalChoices },
      spaceSettingOverride: { findUnique: async () => null },
    },
    billingEnabled: false,
  } as unknown as ExecutorDeps;
  const run = { id: "run", userId: "user", spaceId: "space", modelPinned: false };
  const backups = runModelBackups(deps, run, {}, false, vi.fn(), true);
  const result = await startRunModel(
    deps,
    run,
    {
      provider: "openai",
      id: "fixture-model",
      credential: null,
      thinkingLevel: null,
      connectionId: "organization:removed",
    },
    undefined,
    backups,
    vi.fn(),
  );
  expect(result.failure?.message).toBe(
    "Choose an available organization model or switch to your saved model.",
  );
  expect(findPersonalChoices).not.toHaveBeenCalled();
});

/** 저장한 대체 모델이 이 순서대로인 사람. 계정이나 비밀값은 없다. */
const withBackups = (
  choices: { provider: string; modelId: string; position: number }[],
  declined: { recipientKey: string }[] = [],
) =>
  ({
    prisma: {
      userModelRoleChoice: { findMany: async () => choices },
      spaceSettingOverride: { findUnique: async () => null },
      aiDataDecline: { findMany: async () => declined },
      userModelPreference: { findMany: async () => [] },
      userModelCredential: { findMany: async () => [] },
    },
    billingEnabled: false,
  }) as unknown as ExecutorDeps;
const run = { id: "run", userId: "user", spaceId: "space", modelPinned: false };

it("leaves out a backup whose provider the member declined in the Space", async () => {
  const declined = aiRecipient({ provider: "openai", use: "model" })!;
  const deps = withBackups(
    [
      { provider: "anthropic", modelId: "fixture-primary", position: 0 },
      { provider: "openai", modelId: "fixture-declined", position: 1 },
      { provider: "google", modelId: "fixture-kept", position: 2 },
    ],
    [{ recipientKey: declined.key }],
  );
  const backups = await runModelBackups(deps, run, {}, false, vi.fn()).load();
  expect(backups.map((choice) => choice.modelId)).toEqual(["fixture-kept"]);
});

it("임시 대화에서는 대화를 파일에 남기는 CLI 대체 모델을 뺀다", async () => {
  const providers = "google claude-code opencode-cli antigravity-cli kimi-code-cli openrouter";
  const deps = withBackups(
    providers.split(" ").map((provider, position) => ({ provider, modelId: provider, position })),
  );
  const load = async (temporaryChat: boolean) =>
    (await runModelBackups(deps, run, {}, false, vi.fn(), false, temporaryChat).load())
      .map(({ provider }) => provider)
      .join(" ");
  expect(`google ${await load(false)}`).toBe(providers);
  expect(await load(true)).toBe("openrouter");
  // setup token이 있으면 Claude Code는 대화를 저장하지 않고 답할 수 있다.
  vi.stubEnv("RAKAZO_CLAUDE_CODE_SETUP_TOKEN", "1");
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fake-setup-token");
  expect(await load(true)).toBe("claude-code openrouter");
  vi.unstubAllEnvs();
});
