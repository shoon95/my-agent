import type { Api, Model } from "@earendil-works/pi-ai";
import {
  TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR,
  TEMPORARY_CHAT_CLI_MODEL_ERROR,
} from "@rakazo/core";
import { modelProviderDefinition } from "../models/model-provider-registry.js";
import { antigravityAgent } from "../providers/agent-cli/antigravity/antigravity-agent.js";
import { kimiCodeAgent } from "../providers/agent-cli/kimi-code/kimi-code-agent.js";
import { openCodeAgent } from "../providers/agent-cli/opencode/opencode-agent.js";
import { claudeCodeSetupToken } from "../providers/cli-model/claude-code/cli.js";
import { CLAUDE_CODE_PROVIDER_ID } from "../providers/cli-model/claude-code/provider-id.js";
import type { AcpAgentDescriptor } from "../runtime/acp/acp-agent.js";

/** The agent CLIs a deployment model can run on, each described by its own provider. */
const agentClis: readonly AcpAgentDescriptor[] = [openCodeAgent, antigravityAgent, kimiCodeAgent];

export function agentCli(provider: string): AcpAgentDescriptor | undefined {
  return agentClis.find((descriptor) => descriptor.id === provider);
}

/**
 * 이 모델이 임시 대화에 답할 수 없는 까닭. 로그인한 CLI는 대화를 자기 파일에 남기는데,
 * setup token으로 도는 Claude Code만 그것을 끄고 남은 것을 모두 지울 수 있다.
 */
export function temporaryChatModelRefusal(provider: string | null | undefined): string | undefined {
  if (provider === CLAUDE_CODE_PROVIDER_ID)
    return claudeCodeSetupToken() ? undefined : TEMPORARY_CHAT_CLAUDE_CODE_SIGN_IN_ERROR;
  return provider && agentCli(provider) ? TEMPORARY_CHAT_CLI_MODEL_ERROR : undefined;
}

/** Agent CLIs that also support ordinary personal connections in Settings → Models. */
export function connectableAgentClis(): readonly AcpAgentDescriptor[] {
  return agentClis.filter(
    (descriptor) => modelProviderDefinition(descriptor.id)?.cliConnection !== undefined,
  );
}

/**
 * What the rest of Rakazo knows about a model an agent CLI runs: only whether it sees images,
 * which the CLI's descriptor says. The CLI keeps its own limits, and its plan pays, so no cost.
 */
export function agentCliModel(descriptor: AcpAgentDescriptor, id: string): Model<Api> {
  return {
    id,
    name: id,
    api: "acp",
    provider: descriptor.id,
    baseUrl: "",
    reasoning: false,
    input: descriptor.acceptsImages ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 0,
    maxTokens: 0,
  } as Model<Api>;
}
