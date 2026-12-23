import type { AgentRuntime } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { CLAUDE_CODE_PROVIDER_ID } from "../providers/cli-model/claude-code/provider-id.js";
import type { RunRuntimeEnv } from "../runs/assembly/run-runtime.js";
import { acpAgentRuntime } from "../runtime/acp/acp-runtime.js";
import { connectableAgentClis } from "./agent-clis.js";
import { personalCliAccessCheck } from "./personal-access.js";
import type { PersonalCliHostCheck } from "./personal-cli-connections.js";
import { isPersonalCliHostEligible, personalCliHostRefusal } from "./personal-cli-connections.js";
import { personalCliRuntime } from "./personal-cli-runtime.js";

export function cliModelRuntime(
  env: Pick<RunRuntimeEnv, "defaultProvider" | "defaultModel" | "deploymentModelConfigured">,
  runtime: AgentRuntime,
  deps: { prisma: PrismaClient; billingEnabled?: boolean; hostEligible?: PersonalCliHostCheck },
): AgentRuntime {
  const accessCheck = personalCliAccessCheck(deps);
  const hostEligible = deps.hostEligible ?? isPersonalCliHostEligible;
  let wrapped = runtime;
  let wrappedDeploymentProvider: string | undefined;
  if (env.deploymentModelConfigured) {
    const throughCli = personalCliRuntime(env.defaultProvider, env.defaultModel, accessCheck);
    if (throughCli) {
      wrapped = throughCli(wrapped);
      wrappedDeploymentProvider = env.defaultProvider;
    }
  }
  if (!deps.billingEnabled && typeof deps.prisma.user?.count === "function") {
    for (const descriptor of connectableAgentClis()) {
      if (descriptor.id === wrappedDeploymentProvider) continue;
      wrapped = acpAgentRuntime(wrapped, descriptor, {
        accessCheck: async () => {
          if (!hostEligible()) {
            return personalCliHostRefusal(descriptor);
          }
          return accessCheck();
        },
      });
    }
  }
  return wrapped;
}

/**
 * Removes the conversations the deployment model's CLI saved on this machine once nothing
 * continues them, or undefined when it saves none. Every replica sweeps its own.
 */
export function cliSessionSweeper(
  {
    deploymentModelConfigured,
    defaultProvider,
  }: Pick<RunRuntimeEnv, "defaultProvider" | "deploymentModelConfigured">,
  prisma: PrismaClient,
): (() => Promise<void>) | undefined {
  if (!deploymentModelConfigured || defaultProvider !== CLAUDE_CODE_PROVIDER_ID) return undefined;
  return async () => {
    const { sweepSessions } = await import("../providers/cli-model/claude-code/sessions.js");
    await sweepSessions(async (threadIds) => {
      const threads = await prisma.thread.findMany({
        where: { id: { in: threadIds } },
        select: { id: true, historyCompactionGeneration: true },
      });
      return new Map(threads.map((thread) => [thread.id, thread.historyCompactionGeneration]));
    });
  };
}
