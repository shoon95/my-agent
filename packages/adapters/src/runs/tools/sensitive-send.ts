import type { SensitiveKind } from "@rakazo/contracts";
import type { ApprovalMode, SensitiveFinding } from "@rakazo/core";
import {
  findSensitiveArgs,
  hideSensitive,
  REDACTED_MARKER,
  say,
  whatCouldSend,
} from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { FleetCardSummary } from "../../approvals/approval-ask.js";
import { hidePrivate } from "../../approvals/approval-ask.js";
import { BROADCAST_TEAM_CHAT_REPLY } from "../../messaging/team-chat/team-chat-tools.tool-definition.js";
import { UPDATE_PERSONAL_PLAN } from "../../tasks/personal-plan.tool-definition.js";
import { cardName } from "../../tools/fleet/fleet-fields.js";
import { commandWatchFromTool } from "../../tools/schedule-tools.js";
import { BUS_ARRIVALS, SUBWAY_ARRIVALS } from "../../transit/transit.tool-definition.js";
import { WEATHER_FORECAST } from "../../weather/weather.tool-definition.js";
import type { RunContext } from "../assembly/run-context.js";
import { isRunTainted } from "../assembly/run-context.js";
import { PASSED_EFFECT_STATUSES } from "../lifecycle/run-effects.js";
import type { ToolRequest } from "./run-tool-request.js";

/** Built-ins whose words reach someone else. */
const SAYS_TO_OTHERS = new Set([
  "send_email",
  "send_mac_message",
  "message_agent",
  "place_call",
  "cloud_agent_launch",
  "cloud_agent_reply",
  "feedback",
  BROADCAST_TEAM_CHAT_REPLY,
  "browser_act",
  "computer_act",
  "user_computer_act",
]);
/** Built-ins that send a request, where a key or password is how the bot signs in. */
const REQUESTS = new Set([
  "web_fetch",
  "web_search",
  "paid_request",
  "secret_request",
  "service_call",
  "user_computer_shell",
  BUS_ARRIVALS,
  SUBWAY_ARRIVALS,
  WEATHER_FORECAST,
]);
const CREDENTIALS = new Set<SensitiveKind>(["password", "api_key"]);
const SETS_WATCHES = new Set(["schedule_create", "schedule_update"]);
const COMMANDS = new Set(["shell", "sandbox", "user_computer_shell"]);
/** A command that names an address or a tool that sends. */
export const REACHES_NETWORK = /\b(?:curl|wget|nc|scp|sftp|rsync|ssh|mail|sendmail)\b|:\/\//;
/**
 * The words of a message, which may change on the way to the same place. Only a key that ends in
 * one: `message_id` names a place, and so can an instruction or a query.
 */
const SAYS =
  /(?:^|[^A-Za-z]|(?<=[a-z])(?=[A-Z]))(?:[Bb]ody|[Tt]ext|[Hh]tml|[Mm]arkdown|[Cc]ontent|[Mm]essage|[Ss]ubject|[Cc]aption|[Cc]omment|[Nn]ote)$/;
/** Page actions a card that lists the typed text covers in full. */
const TYPES_AND_CLICKS = new Set(["fill", "type", "click"]);
/** Typing that names no destination, so an earlier approval never covers it. */
const TYPES_ANYWHERE = new Set(["computer_act", "user_computer_act"]);

/** What a call would send out of the bot's reach, or nothing when it stays inside. */
function sentOut(
  request: ToolRequest,
  args: Record<string, unknown>,
  connectorWrite: boolean,
): SensitiveFinding[] {
  const { name } = request;
  // A watch runs its command on its own from then on, so it is read as that command.
  const watched = SETS_WATCHES.has(name) ? commandWatchFromTool(args.watch) : undefined;
  if (watched) return sentOut({ ...request, name: "shell" }, { command: watched }, connectorWrite);
  // Read against the page, and only when people outside the space can open it (holdSharedPageSave).
  if (name === "save_page") return request.fleetSummary?.pageDetails?.added ?? [];
  const says =
    connectorWrite ||
    // The private assistant looks the news topic up in a public web search.
    (name === UPDATE_PERSONAL_PLAN && args.action === "set_news_topic") ||
    (SAYS_TO_OTHERS.has(name) && (name !== "browser_act" || whatCouldSend(name, args)));
  if (!says && !REQUESTS.has(name) && !whatCouldSend(name, args)) return [];
  if (COMMANDS.has(name) && !REACHES_NETWORK.test(JSON.stringify(args))) return [];
  const found = findSensitiveArgs(args);
  return says ? found : found.filter(({ kind }) => !CREDENTIALS.has(kind));
}

/** Where a stored or new request goes, apart from what it says there. */
function destination(name: string, request: unknown): string | undefined {
  if (TYPES_ANYWHERE.has(name)) return undefined;
  if (whatCouldSend(name, (request ?? {}) as Record<string, unknown>) === "page")
    return (request as { sensitiveSite?: string | null }).sensitiveSite ?? undefined;
  const strip = (node: unknown, key: string): unknown => {
    if (Array.isArray(node)) return node.map((item) => strip(item, key));
    if (node && typeof node === "object")
      // The stored request has no undefined fields, as a route in a new one can.
      return Object.fromEntries(
        Object.entries(node).flatMap(([child, value]) =>
          value === undefined ? [] : [[child, strip(value, child)]],
        ),
      );
    return typeof node === "string" && SAYS.test(key) ? "" : node;
  };
  return stableJsonValue(strip(request, ""));
}

export const sameDetail = ({ kind, value }: SensitiveFinding) => `${kind}:${value}`;

/** This run already sent these there, which took the owner's yes. */
async function sentBefore(
  ctx: RunContext,
  request: ToolRequest,
  effectRequest: unknown,
  found: SensitiveFinding[],
): Promise<boolean> {
  const to = destination(request.name, effectRequest);
  if (to === undefined) return false;
  const passed = await ctx.deps.prisma.externalEffect.findMany({
    where: {
      runId: ctx.runId,
      kind: request.replayEffectToolName,
      status: { in: PASSED_EFFECT_STATUSES },
    },
    select: { request: true },
  });
  const sent = new Set(
    passed
      .filter((effect) => destination(request.name, effect.request) === to)
      .flatMap((effect) => findSensitiveArgs(effect.request).map(sameDetail)),
  );
  return found.every((finding) => sent.has(sameDetail(finding)));
}

/** No one but the owner had a say in this run. */
export async function ownersOwnRun(ctx: RunContext): Promise<boolean> {
  return ctx.source.ownerStartedRun && !(await isRunTainted(ctx));
}

/**
 * Personal numbers and credentials a call would send out, found here and never by a model. In Ask
 * and Auto they ask a person whatever the rules say, as a payment does: an Always allow is for a
 * tool, not for what it carries. Never ask sends them in a run the owner started, and asks once
 * someone else's words could have asked for them. The same ones to the same place ask once a run.
 */
export async function checkSensitiveSend(
  ctx: RunContext,
  request: ToolRequest,
  call: {
    args: Record<string, unknown>;
    effectRequest: unknown;
    mode: ApprovalMode;
    /** The page's site, when the gate knows it. */
    site: string | undefined;
    connectorWrite: boolean;
  },
): Promise<{
  asks: boolean;
  found: SensitiveFinding[];
  effectRequest: unknown;
  /** The call's arguments or address as the approval model may see them. */
  forReview: <T>(node: T) => T;
  summary?: FleetCardSummary;
}> {
  const { name } = request;
  const { args, site } = call;
  const found = sentOut(request, args, call.connectorWrite);
  const forReview = <T>(node: T) =>
    hideSensitive(node, request.fleetSummary?.pageDetails?.all ?? found, REDACTED_MARKER);
  const replaysApproval = Boolean(request.approvedEffectKey) || request.nextApprovedTool === name;
  // An approved save is not read against its page again, so it always keeps its card's answer.
  if (!found.length)
    return {
      asks: replaysApproval && name === "save_page",
      found,
      effectRequest: call.effectRequest,
      forReview,
    };
  // The site is stored with the request, so a later call can tell it goes to the same one.
  const effectRequest =
    whatCouldSend(name, args) === "page"
      ? { ...(call.effectRequest as object), sensitiveSite: site ?? null }
      : call.effectRequest;
  const ownersOwn = call.mode === "never" && (await ownersOwnRun(ctx));
  const asks =
    replaysApproval || (!ownersOwn && !(await sentBefore(ctx, request, effectRequest, found)));
  return {
    asks,
    found,
    effectRequest,
    forReview,
    // It shows neither a review's reason nor a file, so the usual card asks about those.
    summary:
      asks && name === "browser_act" ? typingSummary(args, site, ctx.secrets, found) : undefined,
  };
}

function typingSummary(
  { actions }: Record<string, unknown>,
  site: string | undefined,
  secrets: string[],
  found: SensitiveFinding[],
): FleetCardSummary | undefined {
  if (!Array.isArray(actions) || !actions.every((action) => TYPES_AND_CLICKS.has(action?.kind)))
    return undefined;
  const shown = (text: string) => hidePrivate(text, secrets, found);
  return {
    title: site ? say("typeOn", cardName(shown(site))) : say("typeHere"),
    lines: actions.flatMap(({ text }) => (typeof text === "string" ? [shown(text)] : [])),
  };
}
