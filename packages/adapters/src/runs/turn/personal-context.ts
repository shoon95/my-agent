import type { IncomingMessage } from "node:http";
import { request } from "node:http";
import { deadlineSignal, MAIN_BOT_NAME } from "@rakazo/core";
import { chosenMainBotId } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import { redactConnectorPayload } from "../../integrations/connector-safety.js";
import type { AssembledTurn } from "../assembly/run-assembly.js";
import { markReadOutsideContent } from "../assembly/run-context.js";
import type { RunHold } from "../lifecycle/run-attempt.js";

export const PERSONAL_CONTEXT_TIMEOUT_MS = 4_500;
export const PERSONAL_CONTEXT_MAX_CHARS = 200_000;

const PersonalContextResponse = z.object({
  guidance: z.string().optional(),
  data: z.unknown().optional(),
});

/**
 * Only a new turn the person started themselves, in their own chat with their main bot: the one
 * they chose, or else the one named Chief. The service checks the run against the same bot.
 */
async function isMainBotTurn({ deps, run }: RunHold, turn: AssembledTurn): Promise<boolean> {
  const { bot, conversationThread, messagingChannelRun, nonOwnerChatRun, thread } = turn.records;
  const own =
    run.trigger === "user" &&
    turn.capabilities.ownerStartedRun &&
    !nonOwnerChatRun &&
    !messagingChannelRun &&
    !conversationThread.groupId &&
    !thread.externalConversationId &&
    !turn.prompt.turnCheckpoint;
  if (!own) return false;
  const chosen = await chosenMainBotId(deps.prisma, run.userId);
  return chosen ? bot.id === chosen : bot.name === MAIN_BOT_NAME;
}

/**
 * What the private assistant service on this host adds to one turn, where the operator runs one:
 * `guidance` is the service's own fixed text, and `notes` the person's mail, schedule and chats,
 * which quote other people and so belong with the untrusted turn data. The turn goes on without
 * them when the service is away, slow or declines.
 */
export async function personalContext(
  hold: RunHold,
  turn: AssembledTurn,
): Promise<{ guidance?: string; notes?: string } | undefined> {
  const { deps, run, runId, secrets } = hold;
  const socketPath = deps.personalAssistantSocket;
  if (!socketPath) return undefined;
  try {
    if (!(await isMainBotTurn(hold, turn))) return undefined;
    const context = await readPersonalContext(
      socketPath,
      { account: run.userId, run: runId },
      deadlineSignal(PERSONAL_CONTEXT_TIMEOUT_MS, turn.connected.context.signal),
    );
    if (!context) return undefined;
    const { data, guidance } = context;
    if (!data) return { guidance };
    await markReadOutsideContent(turn.ctx, data);
    // Later turns get what this one writes but not these notes, so every message it writes says so.
    if (deps.runLease) deps.runLease.readOutside = true;
    return { guidance, notes: JSON.stringify(redactConnectorPayload(data, secrets)) };
  } catch (error) {
    // A parse error quotes the reply, which is private, so only the kind of failure is logged.
    const { code, name } = error as NodeJS.ErrnoException;
    getLogger().warn("run.personal_context_unavailable", { "error.name": code ?? name });
    return undefined;
  }
}

async function readPersonalContext(
  socketPath: string,
  body: { account: string; run: string },
  signal: AbortSignal,
) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request({ socketPath, method: "POST", path: "/turn", signal, agent: false }, resolve)
      .on("error", reject)
      .end(JSON.stringify(body));
  });
  // Refused: the person turned this off, or the service does not know the run.
  if (response.statusCode !== 200) {
    response.destroy();
    return undefined;
  }
  let text = "";
  for await (const chunk of response.setEncoding("utf8")) {
    text += chunk;
    if (text.length > PERSONAL_CONTEXT_MAX_CHARS) throw new RangeError("Reply over the limit");
  }
  return PersonalContextResponse.parse(JSON.parse(text));
}
