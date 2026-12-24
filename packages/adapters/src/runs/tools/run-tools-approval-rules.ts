import type { ActionApprovalRule } from "@rakazo/contracts";
import {
  APPROVAL_RULES_CHANGED,
  BUILTIN_TOOL_NAMES,
  EffectiveApprovalTargetSchema,
} from "@rakazo/contracts";
import type { WordedText } from "@rakazo/core";
import {
  approvalModeFromPreference,
  approvalRuleApplies,
  approvalRuleEffectChoices,
  approvalRuleLabel,
  appToolApprovalKey,
  CARD_PHRASES,
  ClientError,
  connectorToolApprovalIdentity,
  joinWords,
  previewLine,
  redactSecrets,
  row,
  say,
} from "@rakazo/core";
import { urlSite } from "@rakazo/core/egress";
import {
  ApprovalRulesChangedError,
  accountPreferencesChangesScope,
  findAutoReviewPreference,
  listApprovalRules,
  lockAccountApprovals,
  lockApprovalRule,
  lockSpaceSettings,
  mcpServerIn,
  mcpServerSlugsInEverySpace,
  OrganizationApprovalError,
  organizationPolicyForSpace,
  readEffectiveApprovalRules,
  removeApprovalRule,
  saveApprovalRule,
} from "@rakazo/db";
import { z } from "zod";
import type { FleetCardSummary } from "../../approvals/approval-ask.js";
import { truncate } from "../../approvals/approval-ask.js";
import { USER_COMPUTER_TOOLS } from "../../computers/host/user-computer-tools.js";
import { mcpToolName } from "../../mcp/mcp-tool-permissions.js";
import { cardName, singleLine } from "../../tools/fleet/fleet-fields.js";
import { isLazyCatalogControlRoute } from "../../tools/lazy-tool-catalog.js";
import type { RunContext } from "../assembly/run-context.js";
import { isRunTainted } from "../assembly/run-context.js";
import { isSubagentToolExecution } from "../lifecycle/run-effects.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

export const SUGGEST_APPROVAL_RULE = "suggest_approval_rule";
const APPROVAL_RULE_REASON_MAX_LENGTH = 200;
/** A longer name is cut in the question and stands whole below it. */
const MAX_NAME_LENGTH = 120;

const CHANGES = {
  allow: "always_allow",
  ask: "require_approval",
  block: "deny",
  remove: null,
} as const;
type Change = keyof typeof CHANGES;
type Effect = ActionApprovalRule["effect"];
const ChangeSchema = z.enum(Object.keys(CHANGES) as [Change, ...Change[]]);

const SuggestionSchema = z
  .object({
    change: ChangeSchema,
    tool: z.string().trim().min(1).max(200).optional(),
    site: z.string().trim().min(1).max(2_048).optional(),
    reason: z.string().trim().max(APPROVAL_RULE_REASON_MAX_LENGTH).optional(),
  })
  .strict()
  .refine((input) => (input.tool === undefined) !== (input.site === undefined), {
    message: "Name exactly one tool or one site.",
  });

// The runtime answers these itself, before the approval gate, so a rule would never apply.
const RUNTIME_TOOLS: ReadonlySet<string> = new Set(["ask_user", "request_takeover"]);

const RuleState = z.array(z.object({ matchValue: z.string(), effect: z.string() }));

/** What the approved call writes, the names it covers, and the rules the card showed for them. */
const ApprovedSchema = z.object({
  change: ChangeSchema,
  matchKind: z.enum(["tool", "site"]),
  matchValue: z.string().min(1),
  names: z.array(z.string().min(1)).min(1),
  shown: RuleState,
  target: EffectiveApprovalTargetSchema,
});

// From strictest to loosest; with no rule the approval mode decides, between asking and allowing.
const LOOSENESS: Record<Effect | "default", number> = {
  deny: 0,
  require_approval: 1,
  default: 2,
  always_allow: 3,
};

const NOW: Record<Effect | "default", string> = {
  always_allow: "your rule allows it without asking",
  require_approval: "your rule asks first",
  deny: "your rule blocks it",
  default: "no rule; the approval mode decides",
};

/** The same on the card, in the words of the approval settings. */
const CURRENT: Record<Effect | "default", WordedText> = {
  always_allow: say("alwaysAllow"),
  require_approval: say("alwaysAsk"),
  deny: say("blocked"),
  default: say("none"),
};

function cardTitle(change: Change, name: string): WordedText {
  if (change === "remove") return say("removeRule", name);
  const rule = { allow: "alwaysAllow", ask: "alwaysAsk", block: "block" } as const;
  return say("setRule", name, CARD_PHRASES[rule[change]]);
}

type RuleMatch = {
  value: string;
  names: string[];
  asksEveryTime?: boolean;
  /** The connected server's name, which the saved rules show for it, since its slug can be an id. */
  server?: { name: string; tool: string };
  builtin?: true;
};

/**
 * The rule value a tool name is saved as, and every name the gate matches it by: a built-in by its
 * name, an app action by the key its permissions in Settings use plus the names a card saves.
 */
function toolNames(ctx: RunContext, tool: string): RuleMatch | undefined {
  const builtin = BUILTIN_TOOL_NAMES.find(
    (name) => name === tool.toLowerCase() && !RUNTIME_TOOLS.has(name),
  );
  if (builtin) {
    // The user's own computer goes by the answers on its cards, whatever a rule allows.
    const asksEveryTime = USER_COMPUTER_TOOLS.has(builtin);
    return { value: builtin, names: [builtin], builtin: true, asksEveryTime };
  }
  let connector = ctx.tools.connector.get(tool);
  // A connected action may be listed with an account suffix. Its plain action name is
  // sufficient only when it identifies one offered action with an app-scoped rule.
  if (!connector && !RUNTIME_TOOLS.has(tool.toLowerCase())) {
    const matches = [...ctx.tools.connector.values()].filter(
      (candidate) => candidate.route?.toolName === tool,
    );
    if (matches.length === 1 && appToolApprovalKey(matches[0]?.route)) connector = matches[0];
  }
  // As in an app's permissions: a batch or catalog control runs other actions, which rules match.
  if (!connector || connector.batch || isLazyCatalogControlRoute(connector.route)) return undefined;
  const identity = connectorToolApprovalIdentity(connector.name, connector.route);
  const names = [identity.name, ...identity.aliases];
  const { route } = connector;
  return {
    value: appToolApprovalKey(route) ?? identity.name,
    names,
    asksEveryTime: connector.explicitApproval === true,
    ...(route?.connectorId === "mcp" && route.catalogGroup
      ? { server: { name: route.catalogGroup, tool: route.toolName } }
      : {}),
  };
}

/** An http(s) URL or a bare host with an optional port; anything else is not a site. */
function siteValue(site: string): string | undefined {
  if (/^https?:\/\//i.test(site)) return urlSite(site);
  return /^[\p{L}\p{N}.-]+(:\d+)?$/u.test(site) ? urlSite(`https://${site}`) : undefined;
}

function rulesFor(
  rules: ReadonlyArray<{ id: string; matchKind: string; matchValue: string; effect: string }>,
  matchKind: string,
  names: readonly string[],
) {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return rules.filter(
    (rule) => rule.matchKind === matchKind && wanted.has(rule.matchValue.toLowerCase()),
  );
}

const stateOf = (rules: ReadonlyArray<{ matchValue: string; effect: string }>) =>
  rules
    .map(({ matchValue, effect }) => ({ matchValue, effect }))
    .sort((a, b) => a.matchValue.localeCompare(b.matchValue));

/** The strictest matching rule decides, as at the gate; with none, the approval mode does. */
function currentEffect(rules: ReadonlyArray<{ effect: string }>): Effect | "default" {
  const effects = rules.map((rule) => rule.effect as Effect);
  if (!effects.length) return "default";
  return effects.reduce((now, effect) => (LOOSENESS[effect] < LOOSENESS[now] ? effect : now));
}

/**
 * Checks a proposed rule change and builds its card. The change waits for the person who started
 * the run, in every mode; this refuses what the card should never offer.
 */
export async function prepareApprovalRuleSuggestion(
  ctx: RunContext,
  args: Record<string, unknown>,
): Promise<
  { error: string; code: string } | { args: Record<string, unknown>; summary: FleetCardSummary }
> {
  const { deps, run } = ctx;
  const parsed = SuggestionSchema.safeParse(args);
  if (!parsed.success)
    return {
      code: "approval_rule_invalid_input",
      error: parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
        .join(" "),
    };
  const { change, tool, site, reason } = parsed.data;
  const matchKind = tool !== undefined ? "tool" : "site";
  const resolved: RuleMatch | undefined =
    tool !== undefined
      ? toolNames(ctx, tool)
      : ((value) => (value ? { value, names: [value] } : undefined))(siteValue(site!));
  if (!resolved)
    return {
      code: "approval_rule_invalid_target",
      error:
        tool !== undefined && RUNTIME_TOOLS.has(tool.toLowerCase())
          ? `${tool} only turns to the user, so approval rules do not apply to it.`
          : tool !== undefined
            ? `${tool} is not a tool this bot has. Use the exact listed name from find_tool. For catalog actions, direct the user to the app's permissions in Settings.`
            : `${site} is not a web address.`,
    };
  const { value: matchValue, names, server, builtin } = resolved;
  const effect = CHANGES[change];
  // The gate asks for these every time, whatever a rule says (see toolAllowsStandingApproval).
  const asksEveryTime =
    resolved.asksEveryTime ||
    names.some(
      (name) =>
        !approvalRuleEffectChoices({ effect: "deny", matchKind, matchValue: name }).includes(
          "always_allow",
        ),
    );
  if (
    effect &&
    (!approvalRuleEffectChoices({ effect, matchKind, matchValue }).includes(effect) ||
      (effect === "always_allow" && asksEveryTime))
  )
    return {
      code: "approval_rule_always_ask",
      error: `${tool} asks ${USER_COMPUTER_TOOLS.has(matchValue) ? "until its own card allows it" : "every time"}, so a rule cannot allow it. Leave it as it is.`,
    };
  const scope = { userId: run.userId, spaceId: run.spaceId };
  if (
    effect === "always_allow" &&
    !(await organizationPolicyForSpace(deps.prisma, run.spaceId)).allowPermanentApprovals
  )
    return {
      code: "approval_rule_organization_policy",
      error: new OrganizationApprovalError("permanent approvals").message,
    };
  const { target, rules, preference } = await readEffectiveApprovalRules(deps.prisma, scope);
  const shown = rulesFor(rules, matchKind, names);
  const label = approvalRuleLabel({
    ...{ effect: effect ?? "deny", matchKind, matchValue },
    ...(server ? { server } : {}),
  });
  // A rule under the action's plain name also covers any other app's action of that name, so
  // changing it here would change more than the card shows.
  if (shown.some((rule) => rule.matchValue.toLowerCase() !== matchValue.toLowerCase()))
    return {
      code: "approval_rule_shared_name",
      error: `The user's rule for ${label} also covers other apps' actions with that name. Tell them to change it in Settings → Approvals.`,
    };
  // A rule holds a server's slug and not its id, so another server can fall under it.
  if (server) {
    // An account's rule holds in the member's other Spaces too.
    const servers =
      target.scope === "account"
        ? await mcpServerSlugsInEverySpace(deps.prisma, run.userId)
        : await deps.prisma.mcpServer.findMany({
            where: mcpServerIn(scope),
            select: { slug: true },
          });
    const covered = ({ slug }: { slug: string }) =>
      matchValue.toLowerCase().startsWith(mcpToolName(slug, "").toLowerCase());
    if (servers.filter(covered).length > 1)
      return {
        code: "approval_rule_shared_name",
        error: `A rule for ${label} would also cover another server with the same id. Tell the user to change it in Settings → Approvals.`,
      };
  }
  const now = currentEffect(shown);
  const mode = preference ? approvalModeFromPreference(preference) : undefined;
  // Never ask honours only blocks, so any other rule, or removing one, would change nothing.
  if (mode === "never" && (effect ? !approvalRuleApplies(mode, effect) : now !== "deny"))
    return {
      code: "approval_rule_never_ask",
      error:
        "This space never asks, so only a block rule takes effect. Tell the user to change the approval mode in Settings → Approvals instead.",
    };
  if (change === "remove" ? shown.length === 0 : now === effect && shown.length === 1)
    return {
      code: "approval_rule_unchanged",
      error: `Nothing to change for ${label}: ${NOW[now]}. Tell the user it is already set that way.`,
    };
  // A page, email or tool result could have asked for a looser rule; only the user can.
  if (LOOSENESS[effect ?? "default"] > LOOSENESS[now] && (await isRunTainted(ctx)))
    return {
      code: "approval_rule_outside_content",
      error:
        "This conversation already holds tool results or outside content, so it cannot suggest loosening a rule. Tell the user they can change it in Settings → Approvals.",
    };
  const hide = (text: string) => redactSecrets(text, ctx.secrets);
  // Everyone knows the name of a built-in tool, so no secret is hidden from it.
  const whole = builtin ? label : previewLine(hide(label));
  const name = truncate(whole, MAX_NAME_LENGTH);
  // Again on one line, on which a secret can read as it does elsewhere.
  const why = previewLine(hide(singleLine(hide(reason ?? ""))));
  return {
    args: { change, matchKind, matchValue, names, shown: stateOf(shown), target },
    summary: {
      redacted: true,
      title: cardTitle(change, cardName(name)),
      // How far the rule goes comes first, since a card folds from its end.
      lines: [
        say(target.scope === "account" ? "accountRule" : "spaceRule"),
        // What a site rule does at the gate. One to remove did it until now.
        ...(matchKind === "site"
          ? [say((effect ?? now) === "always_allow" ? "siteAllowed" : "siteRule")]
          : []),
        ...(name === whole ? [] : [row(say("name"), whole)]),
        row(say("current"), CURRENT[now]),
        // The bot's own words, in quotes and under its name, apart from what the card knows.
        ...(why ? [row(joinWords([say("reason"), " (", say("bot"), ")"]), `“${why}”`)] : []),
      ],
    },
  };
}

/**
 * The arguments an approved card's call names in the continuation: the stored rule is not a valid
 * call, and the executor replays the stored rule whatever the call says.
 */
export function approvalRuleCallArgs(request: unknown): unknown {
  const approved = ApprovedSchema.safeParse(request);
  if (!approved.success) return request;
  const { change, matchKind, matchValue } = approved.data;
  return { change, [matchKind]: matchValue };
}

/** Writes the rule the user approved on the card, if its rules are still what the card showed. */
async function suggestApprovalRule(ctx: RunContext, call: ToolCall) {
  const { deps, run } = ctx;
  const approved = ApprovedSchema.safeParse(call.args);
  if (!call.claimedEffect || !approved.success || isSubagentToolExecution(call.executionId))
    return call.finish({ error: "Approval rules change only after the user approves the card." });
  const { change, matchKind, matchValue, names, shown, target } = approved.data;
  const scope = { userId: run.userId, spaceId: run.spaceId };
  try {
    await deps.prisma.$transaction(async (tx) => {
      // The same lock every rule write takes, so nothing changes between this check and the write.
      await lockSpaceSettings(tx, scope);
      // Another Space can change the account's mode or rule, so the check waits on their locks too.
      if (target.scope === "account") await lockAccountApprovals(tx, scope);
      await lockApprovalRule(tx, scope, target.scope, { matchKind, matchValue });
      const current = rulesFor(await listApprovalRules(tx, scope, target.scope), matchKind, names);
      if (JSON.stringify(stateOf(current)) !== JSON.stringify(stateOf(shown)))
        throw new ApprovalRulesChangedError();
      const effect = CHANGES[change];
      // The mode may have changed since the card; Never ask would ignore anything but a block.
      const preference = await findAutoReviewPreference(tx, scope, target.scope);
      if (
        preference &&
        approvalModeFromPreference(preference) === "never" &&
        (effect ? !approvalRuleApplies("never", effect) : currentEffect(current) !== "deny")
      )
        throw new ApprovalRulesChangedError();
      if (effect)
        await saveApprovalRule(tx, scope, { effect, matchKind, matchValue }, undefined, target);
      else
        for (const rule of current) await removeApprovalRule(tx, scope, rule.id, undefined, target);
    });
  } catch (error) {
    if (error instanceof OrganizationApprovalError) return call.finish({ error: error.message });
    if (error instanceof ClientError && error.code === APPROVAL_RULES_CHANGED)
      return call.finish({
        error: "The user's approval settings changed after the card was shown. Nothing was saved.",
      });
    throw error;
  }
  ctx.trust.forgetApprovalRules();
  await deps.events.publishSpaceChange?.(accountPreferencesChangesScope(run.userId), "preferences");
  return call.finish({ saved: true, change });
}

export const approvalRuleTools: ToolHandlers = { [SUGGEST_APPROVAL_RULE]: suggestApprovalRule };
