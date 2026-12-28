import type { BotSecretDestination } from "@rakazo/contracts";
import { cardTitleText, say } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { z } from "zod";
import type { FleetCardSummary } from "../../approvals/approval-ask.js";
import type { RunContext } from "../../runs/assembly/run-context.js";
import type { ToolHandlers } from "../../runs/tools/run-tool-gate.js";
import {
  botSecretToolView,
  findBotSecret,
  findCommandVariableConflict,
  HIDDEN_ITEM,
  resolveRequestSecretDestination,
  storeBotSecret,
} from "../bot-secrets.js";
import { SAVE_NEW_KEY } from "./new-key.tool-definition.js";
import type { NewKeyPage } from "./new-key-page.js";
import { keysOn, newKeys } from "./new-key-page.js";
import { pressKeyButton, readKeyPage } from "./press-key-button.js";

const Input = z.object({
  ref: z.string().trim().min(1).max(200),
  permissions: z.string().trim().min(1).max(500),
  starts_with: z.string().trim().min(2).max(40).optional(),
});
const NOT_SAVED =
  "The site made the key, but it could not be saved, and the page was closed. Tell the user and delete the unused key on the site before making another.";

const NOT_FOUND_NEXT = "Then use request_secret instead of trying again.";

function destinationOf(args: Record<string, unknown>) {
  const { destination, error } = resolveRequestSecretDestination(args);
  if (!destination) return { error: error ?? "save_new_key needs credential." };
  const { type } = destination.auth;
  if (type === "login" || type === "card" || type === "contact")
    return { error: "save_new_key saves an API key: use auth bearer, header, basic or command." };
  return { destination };
}

async function nameTaken(ctx: RunContext, destination: BotSecretDestination) {
  const conflict = await findCommandVariableConflict(ctx.deps.prisma, ctx.run, destination);
  if (conflict) return `${conflict} is already exported as the same variable. Choose another name.`;
  const found = await findBotSecret(ctx.deps.prisma, ctx.run, destination.name);
  if (!found) return undefined;
  return "hidden" in found
    ? HIDDEN_ITEM
    : "A credential with this name is already saved. Use it, or choose another name.";
}

function summaryOf(
  page: NewKeyPage,
  destination: BotSecretDestination,
  permissions: string,
): FleetCardSummary {
  return {
    onceOnly: true,
    title: say("newKey", new URL(page.origin).host, cardTitleText(destination.name)),
    lines: [
      destination.origin
        ? say("keySentTo", new URL(destination.origin).host)
        : say("keyForCommands"),
      say("keyButton", page.button),
      say("keyPermissions", permissions),
      ...(page.selected.length ? [say("keySelected", page.selected.join(", "))] : []),
    ],
  };
}

/** 승인 카드에 쓸 화면을 읽어 요청에 담는다. 아무것도 누르지 않는다. */
export async function prepareNewKey(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; summary: FleetCardSummary } | { error: string }> {
  const input = Input.safeParse(args);
  if (!input.success) return { error: "save_new_key needs ref, credential and permissions." };
  const target = destinationOf(args);
  if (!target.destination) return { error: target.error };
  const taken = await nameTaken(ctx, target.destination);
  if (taken) return { error: taken };
  const read = await readKeyPage(ctx, SAVE_NEW_KEY, input.data.ref);
  if ("error" in read) return read;
  const { page } = read;
  return {
    args: { ...input.data, credential: target.destination, page },
    summary: summaryOf(page, target.destination, input.data.permissions),
  };
}

export const newKeyTools: ToolHandlers = {
  async [SAVE_NEW_KEY](ctx, call) {
    const { deps, run } = ctx;
    const input = Input.safeParse(call.args);
    const target = destinationOf(call.args);
    if (!input.success) return call.finish({ error: "save_new_key needs ref and permissions." });
    if (!target.destination) return call.finish({ error: target.error });
    const { destination } = target;
    const taken = await nameTaken(ctx, destination);
    if (taken) return call.finish({ error: taken });
    const { ref, starts_with } = input.data;
    const made = await pressKeyButton(ctx, call, ref, NOT_FOUND_NEXT, (before) => {
      const known = keysOn(before);
      return (page) => newKeys(known, page, starts_with);
    });
    if ("error" in made) return call.finish(made);
    try {
      await storeBotSecret({
        prisma: deps.prisma,
        secretStore: deps.secretStore,
        scope: run,
        createOnly: true,
        destination,
        plaintext: made.key,
      });
    } catch (error) {
      getLogger().warn("a new key could not be saved", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return call.finish({ error: NOT_SAVED });
    }
    return call.finish({ saved: true, ...botSecretToolView(destination) });
  },
};
