import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type {
  ActionApprovalRule,
  ApprovalAnswerOutcome,
  SensitiveKind,
  ToolApprovalValue,
} from "@rakazo/contracts";
import {
  ALWAYS_ALLOW_BATCH_LABEL,
  ALWAYS_ALLOW_ROUTINE_LABEL,
  ANY_SITE_RULE_VALUE,
} from "@rakazo/contracts";
import type { ApprovalRuleChoice } from "@rakazo/core";
import { approvalRuleLabel, CARD_NOT_WAITING_ERROR, parseRoutineToolRuleValue } from "@rakazo/core";
import { toolDisplayName } from "./korean-catalog.js";
import { errorText } from "./user-error.js";

export function alwaysAllowActionLabel(label: string, site?: string): string {
  // The card's title names the site, and the short label keeps the buttons on one line.
  if (site) return t({ message: "Always allow", context: "answer" });
  if (label === ALWAYS_ALLOW_BATCH_LABEL) return t`Always allow these tools`;
  if (label === ALWAYS_ALLOW_ROUTINE_LABEL) return t`Always allow for this routine`;
  return t`Always allow this tool`;
}

/** The approval answer that saves an Always allow for every site. */
export function allowEverySiteLabel(): string {
  return t`Allow every site`;
}

/** Asks for the action of an approval nobody answered in time again; the chat shows it as sent. */
export function redoApprovalLabel(): string {
  return t`Do it again`;
}

export function redoneApprovalLabel(): string {
  return t`Started again`;
}

/** Why an answer given to several cards at once left this one out. */
export function leftOutReason(outcome: Exclude<ApprovalAnswerOutcome, "done">): string {
  if (outcome === "changed") return t`Changed after you selected it`;
  if (outcome === "single") return t`Can only be allowed one at a time`;
  if (outcome === "failed") return t`Could not submit answer`;
  return errorText(CARD_NOT_WAITING_ERROR);
}

/** Each reason a card was left out, once, with how many it holds. */
export function leftOutReasons(outcomes: ApprovalAnswerOutcome[]): string {
  const counts = new Map<string, number>();
  for (const outcome of outcomes) {
    if (outcome === "done") continue;
    const reason = leftOutReason(outcome);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([reason, count]) => `${reason} (${count})`).join("\n");
}

/** 규칙을 고르는 목록. 이름을 보이는 언어로 바꾸고 그 이름순으로 다시 놓는다. */
export function localizedRuleChoices(choices: ApprovalRuleChoice[]): ApprovalRuleChoice[] {
  return choices
    .map((choice) => ({ ...choice, label: toolDisplayName(choice.matchValue, choice.label) }))
    .sort((a, b) => a.label.localeCompare(b.label, i18n.locale || undefined));
}

/** A saved rule's name in the approval settings. */
export function approvalRuleTitle(rule: ActionApprovalRule): string {
  if (rule.matchKind === "site" && rule.matchValue === ANY_SITE_RULE_VALUE) return t`Every site`;
  const label = approvalRuleLabel(rule);
  const routine = rule.matchKind === "tool" && parseRoutineToolRuleValue(rule.matchValue);
  if (routine) {
    const tool = toolDisplayName(routine.tool, label.split(" · ")[0]!);
    return `${tool} · ${rule.routine?.name ?? t`One routine`}`;
  }
  return rule.matchKind === "tool" ? toolDisplayName(rule.matchValue, label) : label;
}

export function toolApprovalSource(source: string, provider?: string) {
  return provider
    ? t`${source} · Approval required by ${provider}`
    : t`Approval requested by ${source}`;
}

/** Keep broad grants and denial unmistakable even when a server supplies misleading labels. */
export function toolApprovalLabel(value: ToolApprovalValue) {
  switch (value) {
    case "ALLOW_ONCE":
      return t`Allow once`;
    case "ALLOW_TOOL_ALWAYS":
      return t`Always allow this tool`;
    case "DENY_ONCE":
      return t`Deny`;
    case "ALLOW_RESOURCE_ALWAYS":
      return t`Always allow for these items`;
    case "ALLOW_OWNER_ALWAYS":
      return t`Always allow for these owners`;
    case "ALLOW_AUDIENCE_ALWAYS":
      return t`Always allow for these recipients`;
  }
}

/** Above the private details an action would send. */
export function sensitiveNotice(): string {
  return t`Private details in this action`;
}

export function sensitiveKindLabel(kind: SensitiveKind): string {
  switch (kind) {
    case "resident_number":
      return t`Resident registration number`;
    case "card_number":
      return t`Card number`;
    case "passport_number":
      return t`Passport number`;
    case "driver_license":
      return t`Driver’s license number`;
    case "password":
      return t`Password`;
    case "api_key":
      return t`API key`;
  }
}
