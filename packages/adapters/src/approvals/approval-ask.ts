import type { ConnectorTool, ToolBatch } from "@rakazo/adapter-kit";
import type { AskReceipt, MessageBlock } from "@rakazo/contracts";
import {
  ALWAYS_ALLOW_BATCH_LABEL,
  ALWAYS_ALLOW_ROUTINE_LABEL,
  BOT_INSTRUCTIONS_MAX_LENGTH,
  draftBatchEntry,
  OutgoingDraft,
  TEAM_CHAT_RULES_MAX_LENGTH,
} from "@rakazo/contracts";
import type { CardPhrase, SensitiveFinding, WordedText } from "@rakazo/core";
import {
  actionName,
  batchActions,
  CARD_TITLE_ESCAPED_CHARACTERS,
  cardTitleText,
  cleanWords,
  connectionToolActionLabel,
  explanation,
  findSensitiveArgs,
  hideInText,
  hideSensitive,
  joinWords,
  messagingProviderName,
  previewLine,
  protectedValues,
  redactSecrets,
  routineToolRuleFor,
  SITE_SENDING_TOOLS,
  sanitizeMessagingLabel,
  say,
  sliceWellFormed,
  standingApprovalTool,
} from "@rakazo/core";
import { urlSite } from "@rakazo/core/egress";
import {
  USER_COMPUTER_SCREEN_TOOLS,
  userComputerAppName,
} from "../computers/host/user-computer-tools.js";
import { CONNECT_CREDENTIAL_PROXY } from "../credential-proxy/credential-proxy.tool-definition.js";
import { unscopedConnectorToolName } from "../integrations/connector-tool-name.js";
import { EMAIL_TO_KEYS } from "../integrations/mcp-outgoing-draft.js";
import type { CalendarNames } from "./calendar-card.js";
import { calendarCard } from "./calendar-card.js";
import type { CardGroup, ValueRow } from "./card-rows.js";
import { byRank, cardText, cutText, fittingLines, valueRow } from "./card-rows.js";
import { clockCard } from "./clock-card.js";
import { instructionWords } from "./instruction-words.js";
import {
  argumentName,
  CHECK_VIDEO,
  checksVideo,
  deletion,
  drawnArgs,
  hiddenArgs,
  hidesInstructions,
  isInstructions,
  isTechnical,
  joinedArgs,
  ownQuestion,
  pageHost,
  screenStep,
  toolFrame,
  usingQuestion,
  valuePhrase,
} from "./own-tool-words.js";
import { plainCard, plainReason } from "./plain-card.js";
import type { WhyAsked } from "./why-asked.js";
import { serverReason } from "./why-asked.js";

export const MAX_APPROVAL_SUMMARY_LENGTH = 500;
export const MAX_APPROVAL_DETAIL_LENGTH = 4_000;
/** What a request for another bot's settings may say: the longest team chat rules, and more. */
export const MAX_CHILD_SETTINGS_LENGTH = TEAM_CHAT_RULES_MAX_LENGTH + MAX_APPROVAL_DETAIL_LENGTH;
/** Longer fetch URLs are refused, so an approval card always shows the whole URL it sends. */
export const MAX_FETCH_URL_LENGTH = 2_048;

/** A fleet card built from the resolved request: a title and the lines under it. */
/** `onceOnly`: the card never offers Always allow, as for a purchase. */
/** `receipt`: a payment's order, which apps draw in place of the lines. */
export type FleetCardSummary = {
  title: string | WordedText;
  lines: (string | WordedText)[];
  /** The values are redacted already, so a secret such as `on` leaves the card's own words alone. */
  redacted?: true;
  onceOnly?: boolean;
  receipt?: AskReceipt;
  /** A page save's private details, already masked in the lines: those it adds, and all of them. */
  pageDetails?: { added: SensitiveFinding[]; all: SensitiveFinding[] };
};

/**
 * The child instruction card shows the whole new text, so its detail holds the longest
 * instructions plus the two length lines above them. A child settings card has room beside the
 * request for the settings' names, and for eight characters that stand for a hidden one, as do
 * those of a bot's model or routine and of groups. A phone call's holds how the call goes under
 * its values, a shared page's who can open it, and a screen's the names of its steps.
 */
export function approvalDetailLength(toolName: string): number {
  if (toolName === "set_child_instructions")
    return BOT_INSTRUCTIONS_MAX_LENGTH + MAX_APPROVAL_SUMMARY_LENGTH;
  if (toolName === "update_bot") return 8 * MAX_CHILD_SETTINGS_LENGTH + MAX_APPROVAL_SUMMARY_LENGTH;
  const signed = ["set_child_bot_model", "create_child_routine", "create_group", "update_group"];
  if (signed.includes(toolName))
    return 8 * MAX_APPROVAL_DETAIL_LENGTH + MAX_APPROVAL_SUMMARY_LENGTH;
  if (toolName === "place_call")
    return MAX_APPROVAL_DETAIL_LENGTH + 2 * MAX_APPROVAL_SUMMARY_LENGTH;
  if (toolName === "save_page" || USER_COMPUTER_SCREEN_TOOLS.has(toolName))
    return MAX_APPROVAL_DETAIL_LENGTH + MAX_APPROVAL_SUMMARY_LENGTH;
  return MAX_APPROVAL_DETAIL_LENGTH;
}

function redactReceipt(receipt: AskReceipt, secrets: string[]): AskReceipt {
  const clean = (text: string) => redactSecrets(text, secrets);
  return {
    ...receipt,
    ...(receipt.button ? { button: clean(receipt.button) } : {}),
    items: receipt.items.map((item) => ({ name: clean(item.name), amount: clean(item.amount) })),
    ...(receipt.amount ? { amount: clean(receipt.amount) } : {}),
    ...(receipt.total ? { total: clean(receipt.total) } : {}),
    ...(receipt.deliverTo ? { deliverTo: clean(receipt.deliverTo) } : {}),
  };
}

export type ApprovalCardOptions = {
  reviewReason?: string;
  /** Why the call asks, for a card without a `reviewReason`. */
  why?: WhyAsked;
  summary?: FleetCardSummary;
  batch?: ToolBatch;
  /** The approval asks every time, so the card never offers Always allow. */
  onceOnly?: boolean;
  outgoingDraft?: ConnectorTool["outgoingDraft"];
  allowOutgoingDraft?: boolean;
  calendarNames?: CalendarNames;
  /** Personal numbers and credentials the call carries: named masked, hidden in the card's text. */
  sensitive?: SensitiveFinding[];
  /** 연결한 서버의 도구면 제목이 어느 계정에서 하는 일인지 알린다. */
  route?: ConnectorTool["route"];
  /** The zone of the person's account, whose clock a new routine goes by if it names none. */
  timeZone?: string;
};

/** A card names this many private details, then says how many more there are. */
const MAX_NAMED_DETAILS = 10;

export function buildApprovalAskBlock(
  effectId: string,
  toolName: string,
  args: Record<string, unknown>,
  secrets: string[],
  options?: ApprovalCardOptions,
): MessageBlock {
  const folds = { technical: isTechnical(toolName), why: options?.why };
  const reviewed = options?.reviewReason?.trim();
  const unexplained =
    hidesInstructions(toolName, args) && (!reviewed || Boolean(serverReason(reviewed)));
  const plain = (block: MessageBlock) =>
    block.kind === "ask"
      ? plainCard(unexplained ? { ...block, ...withUnexplained(block) } : block, folds)
      : block;
  const found = options?.sensitive ?? [];
  if (!found.length) return plain(approvalAskBlock(effectId, toolName, args, secrets, options));
  // The bot's own secrets go first, since one can hold such a number within it.
  const hide = <T>(node: T) => hideSensitive(redactLeaves(node, secrets) as T, found);
  const hidden = approvalAskBlock(effectId, toolName, hiddenArgs(toolName, args, hide), secrets, {
    ...options,
    reviewReason: hide(options?.reviewReason),
    summary: hide(options?.summary),
    // Editing the draft would need the values themselves.
    allowOutgoingDraft: false,
  });
  const block = plain(hidden);
  if (block.kind !== "ask") return block;
  const more = found.length - MAX_NAMED_DETAILS;
  return {
    ...block,
    sensitive: found.slice(0, MAX_NAMED_DETAILS).map(({ kind, masked }) => ({ kind, masked })),
    ...(more > 0 ? { sensitiveMore: more } : {}),
  };
}

/** Nothing said what the hidden instructions do, so the card admits it rather than only ask. */
function withUnexplained(block: Extract<MessageBlock, { kind: "ask" }>) {
  const given: WordedText = { text: block.detail ?? "", marks: block.words?.detail ?? [] };
  const detail = joinWords(
    [...(given.text ? [given] : []), explanation(say("whyUnexplained"))],
    "\n",
  );
  return { detail: detail.text, words: { ...block.words, detail: detail.marks } };
}

function approvalAskBlock(
  effectId: string,
  toolName: string,
  args: Record<string, unknown>,
  secrets: string[],
  options?: ApprovalCardOptions,
): MessageBlock {
  const onceOnly = !standingApprovalTool(toolName, args) || Boolean(options?.onceOnly);
  const draft = options?.allowOutgoingDraft
    ? outgoingDraftForApproval(options, args, secrets)
    : undefined;
  if (draft) {
    const reviewReason = options?.reviewReason?.trim();
    return {
      kind: "ask",
      approvalEffectId: effectId,
      text: draft.source,
      outgoingDraft: draft,
      detail: reviewReason
        ? truncate(redactSecrets(reviewReason, secrets), MAX_APPROVAL_DETAIL_LENGTH)
        : undefined,
      status: "pending",
      actions: [
        // The label is what a chat's history and export record as the answer.
        { id: "allow", label: draft.values.kind === "post" ? "Post" : "Send" },
        { id: "deny", label: "Discard" },
      ],
    };
  }
  if (options?.summary) {
    // Built from what was resolved before the effect was recorded, not from what the model typed.
    // The review reason leads, so the approver still sees why the call was held. It is redacted and
    // bounded like the title. The lines were checked to fit by themselves, so they keep their room.
    const toHide = options.summary.redacted ? [] : secrets;
    const reviewed = options.reviewReason?.trim();
    const reason = reviewed && reasonWords(reviewed, secrets, MAX_APPROVAL_SUMMARY_LENGTH);
    const lines = cleanWords(joinWords(options.summary.lines, "\n"), (text) =>
      truncate(redactSecrets(text, toHide), approvalDetailLength(toolName)),
    );
    const title = cardTitle(options.summary.title, toHide);
    const detail = reason ? joinWords([reason, ...(lines.text ? [lines] : [])], "\n") : lines;
    return {
      kind: "ask",
      approvalEffectId: effectId,
      text: title.text,
      ...(title.marks.length || detail.marks.length
        ? { words: { text: title.marks, detail: detail.marks } }
        : {}),
      detail: detail.text,
      detailFormat: toolName === "set_child_instructions" ? "code" : "text",
      ...(options.summary.receipt
        ? { receipt: redactReceipt(options.summary.receipt, secrets) }
        : {}),
      status: "pending",
      actions:
        onceOnly || options.summary.onceOnly
          ? [
              // Approving a child bot's instruction replacement applies it at once, so the
              // button names the action instead of a generic allow.
              {
                id: "allow",
                label:
                  toolName === "set_child_instructions" || toolName === "suggest_approval_rule"
                    ? "Apply now"
                    : "Allow once",
              },
              { id: "deny", label: "Deny" },
            ]
          : [
              { id: "allow", label: "Allow once" },
              {
                id: "always",
                label: routineToolRuleFor(toolName, args)
                  ? ALWAYS_ALLOW_ROUTINE_LABEL
                  : "Always allow this tool",
              },
              { id: "deny", label: "Deny" },
            ],
    };
  }
  if (toolName === "respond_agent_connection") {
    const name = escapeCardTitle(sanitizeMessagingLabel(String(args.requester_name ?? "agent")));
    const answer = args.accept === true ? "Approve" : "Decline";
    const title = cardTitle(say("answerConnection", answer, redactSecrets(name, secrets)), secrets);
    const from = explanation(
      redactSecrets(
        `${messagingProviderName(String(args.requester_provider ?? ""))}: ${String(args.requester_address ?? "").replace(/[\r\n]/g, " ")}`,
        secrets,
      ),
    );
    return {
      kind: "ask",
      approvalEffectId: effectId,
      text: title.text,
      words: { text: title.marks, detail: from.marks },
      detail: from.text,
      detailFormat: "text",
      status: "pending",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    };
  }
  // Only an instruction change held for approval carries the text it replaces.
  if (toolName === "update_bot" && typeof args.previousInstructions === "string") {
    const before = redactSecrets(String(args.previousInstructions ?? ""), secrets);
    const after = redactSecrets(String(args.instructions ?? ""), secrets);
    const reason = redactSecrets(String(args.reason), secrets);
    // The approval model read the change, so what it says takes the place of the bot's own reason.
    const reviewed = options?.reviewReason?.trim();
    const told =
      reviewed && !serverReason(reviewed)
        ? reasonWords(reviewed, secrets, MAX_APPROVAL_SUMMARY_LENGTH)
        : plainReason(reason);
    const detail = joinWords([told, ...instructionWords(after, before)], "\n");
    return {
      kind: "ask",
      approvalEffectId: effectId,
      text: "Update instructions?",
      detail: detail.text,
      words: { detail: detail.marks },
      instructionUpdate: {
        botId: String(args.botId ?? ""),
        before,
        after,
        reason,
      },
      detailFormat: "code",
      status: "pending",
      actions: [
        { id: "allow", label: "Apply" },
        { id: "deny", label: "Dismiss" },
      ],
    };
  }
  if (USER_COMPUTER_SCREEN_TOOLS.has(toolName)) {
    const app = escapeCardTitle(userComputerAppName(args.app));
    const title = say("useApp", app || "an app");
    const redact = (text: string) => redactSecrets(text, asWritten(secrets));
    const actions = Array.isArray(args.actions) ? args.actions : [];
    const rows = actions.map((action) => screenStep(action, redact));
    const steps = cleanWords(cardText([], [{ rows }], approvalDetailLength(toolName)), redact);
    return {
      kind: "ask",
      approvalEffectId: effectId,
      text: title.text,
      words: { text: title.marks, ...(rows.length ? { detail: steps.marks } : {}) },
      ...(rows.length ? { detail: steps.text, detailFormat: "code" as const } : {}),
      status: "pending",
      actions: [
        { id: "allow", label: "Allow in this space" },
        { id: "deny", label: "Deny" },
      ],
    };
  }
  if (toolName === "user_computer_shell") {
    const title = say("runOnComputer");
    return {
      kind: "ask",
      approvalEffectId: effectId,
      text: title.text,
      words: { text: title.marks },
      detail: truncate(
        redactSecrets(commandInFolder(args.command, String(args.cwd ?? "").trim()), secrets),
        MAX_APPROVAL_DETAIL_LENGTH,
      ),
      detailFormat: "code",
      status: "pending",
      actions: [
        { id: "allow", label: "Allow in this space" },
        { id: "deny", label: "Deny" },
      ],
    };
  }
  const site = siteOnCard(toolName, args, secrets);
  // A rule for a site the card cannot name would be one nobody can check, and it would keep the
  // secret in the settings.
  const fetchSite = site?.whole ? site.name : undefined;
  const offersOnce = onceOnly || site?.whole === false;
  const batch = options?.batch;
  const scope = batch?.approvalScope;
  const scopedActions = batch && scope ? batchActions(batch, args).actions : [];
  const scopeLines = scope ? [scope.connectionName, ...scopedActions] : [];
  // Redacted first: a line break or sign could hide a secret from the search.
  const safe = <T>(value: T) => redactLeaves(value, secrets) as T;
  const worded = batch
    ? undefined
    : (calendarCard(toolName, safe(args), safe(options?.calendarNames)) ??
      clockCard(toolName, safe(args)));
  // A title the question would cut shows whole among the raw arguments.
  const inWords =
    worded && worded.title.text.length <= MAX_APPROVAL_SUMMARY_LENGTH ? worded : undefined;
  const written = [...asWritten(secrets), ...(site?.hidden ?? [])];
  const title = cardTitle(
    inWords?.title ?? approvalQuestion(toolName, args, batch, written, options?.route),
    written,
  );
  const detail = approvalDetail(
    toolName,
    args,
    options?.reviewReason,
    batch,
    written,
    scopeLines,
    inWords,
    options?.timeZone,
    options?.why,
  );
  const fullScopeShown = detail.text.startsWith(scopeLines.join("\n"));
  return {
    kind: "ask",
    approvalEffectId: effectId,
    text: title.text,
    detail: detail.text || undefined,
    words: { text: title.marks, detail: detail.marks },
    ...(fetchSite ? { site: fetchSite } : {}),
    // Fetches can ask about many sites, so the owner can stop being asked about any of them. A
    // flag rather than an action, so apps that predate it keep showing the usual card.
    ...(toolName === "web_fetch" && fetchSite && !offersOnce && fullScopeShown
      ? { anySite: true as const }
      : {}),
    status: "pending",
    actions:
      toolName === "create_space"
        ? [
            { id: "allow", label: "Create space", outcome: "created" },
            { id: "deny", label: "Cancel", outcome: "cancelled" },
          ]
        : offersOnce || !fullScopeShown
          ? [
              { id: "allow", label: "Allow once" },
              { id: "deny", label: "Deny" },
            ]
          : [
              { id: "allow", label: "Allow once" },
              {
                id: "always",
                label: fetchSite
                  ? `Always allow ${fetchSite}`
                  : scopedActions.length > 1
                    ? ALWAYS_ALLOW_BATCH_LABEL
                    : "Always allow this tool",
              },
              { id: "deny", label: "Deny" },
            ],
  };
}

/** Why the approval model asks, or the card's own words where only the server gave a reason. */
function reasonWords(reviewReason: string, secrets: string[], limit: number): WordedText {
  const reason = redactSecrets(reviewReason.trim(), secrets).replace(/\u2014|\u2013/g, "-");
  const own = serverReason(reviewReason);
  return own ? explanation(own) : plainReason(cutText(reason, limit));
}

/** A folder with a space at either end is quoted, or it reads as another folder. */
function commandInFolder(command: unknown, folder: string): string {
  const shown = folder === folder.trim() ? folder : JSON.stringify(folder);
  return `${shown ? `cd ${shown}\n` : ""}${String(command ?? "")}`;
}

/** 제목은 마크다운으로 그려지므로 사람이 지은 이름이 서식으로 바뀌지 않게 한다. */
function escapeCardTitle(name: string): string {
  return name.replace(new RegExp(CARD_TITLE_ESCAPED_CHARACTERS, "g"), "\\$&");
}

/**
 * The site a request goes to, as its card names it. A host is in small letters, where a search
 * for a secret as written would miss it, so `hidden` holds the secrets in it that way. When one
 * is part of the site, the site is not `whole` and the name is the host without the secret.
 */
function siteOnCard(toolName: string, args: Record<string, unknown>, secrets: string[]) {
  if (!SITE_SENDING_TOOLS.has(toolName) || typeof args.url !== "string") return undefined;
  const site = urlSite(args.url);
  if (!site) return undefined;
  const { hostname } = new URL(args.url);
  const hidden = protectedValues(secrets)
    .map((secret) => secret.toLowerCase())
    .filter((secret) => hostname.includes(secret));
  const host = redactSecrets(hostname, hidden);
  const whole = !hidden.length || host.endsWith(`.${site}`);
  return { name: whole ? site : host, whole, hidden };
}

/** A batch is named by the actions it runs; "…" stands for an entry that names none. */
function batchActionNames(
  args: Record<string, unknown>,
  batchShape: ToolBatch | undefined,
  secrets: string[],
): string | undefined {
  const batch = batchShape && batchActions(batchShape, args);
  if (!batch?.actions.length) return undefined;
  return [
    ...batch.actions.map((action) =>
      (batchShape?.approvalScope ? connectionToolActionLabel : readableToolName)(
        redactSecrets(action, secrets),
      ),
    ),
    ...(batch.complete ? [] : ["…"]),
  ].join(", ");
}

/**
 * What an approval is for, in words and without its arguments, for an alert that leaves the card:
 * a batch call's actions, otherwise the tool itself.
 */
export function approvalActionName(
  toolName: string,
  args: Record<string, unknown>,
  batch: ToolBatch | undefined,
  secrets: string[],
): string {
  if (checksVideo(toolName, args)) return CHECK_VIDEO;
  return (
    batchActionNames(args, batch, secrets) ?? readableToolName(redactSecrets(toolName, secrets))
  );
}

function cardTitle(title: string | WordedText, secrets: string[]): WordedText {
  return cleanWords(joinWords([title]), (text) =>
    truncate(redactSecrets(text, secrets), MAX_APPROVAL_SUMMARY_LENGTH),
  );
}

/** A card's title. One without a phrase of its own names the action in a frame apps can word. */
function approvalQuestion(
  toolName: string,
  args: Record<string, unknown>,
  batchShape: ToolBatch | undefined,
  secrets: string[],
  route?: ConnectorTool["route"],
): WordedText {
  // A character that turns text around would turn the rest of a worded question too. Redacted
  // first, since a sign put in a secret would hide it from the search.
  const clean = (text: string) => previewLine(redactSecrets(text, secrets));
  const ask = (phrase: CardPhrase, name: string) => say(phrase, cardTitleText(clean(name)));
  const batchName = batchActionNames(args, batchShape, secrets);
  if (batchName) return ask("allow", batchName);
  if (toolName === "archive_bot") {
    const name = args.confirm_name ?? args.confirmName;
    return name
      ? say("archiveBot", cardTitleText(nameInTitle(String(name), secrets)))
      : ask("allow", "Archive bot");
  }
  if (toolName === "create_space") {
    return ask("createSpace", args.name ? String(args.name) : "Untitled");
  }
  if (toolName === "attach_file" && args.screenshot === true) {
    return say("shareScreen");
  }
  if (toolName === CONNECT_CREDENTIAL_PROXY) return say("connectKeys");
  const site = siteOnCard(toolName, args, secrets);
  if (site) return ask(toolName === "web_fetch" ? "fetch" : "paidRequest", site.name);
  const host = pageHost(toolName, args, secrets);
  if (host) return ask("openPage", host);
  const named = (name: string) => cardTitleText(nameInTitle(name, secrets));
  const deleted = deletion(toolName, args)?.name;
  if (deleted) return say("delete", named(deleted));
  const using = usingQuestion(toolName, args, named, (text) => redactSecrets(text, secrets));
  if (using) return using;
  const target = questionTarget(args, secrets);
  // Without a recipient, the target is something else, such as the title.
  if (args.to && target) {
    if (toolName === "send_email") return ask("sendEmail", target);
    if (toolName === "draft_mac_mail") return ask("draftMail", target);
  }
  if (toolName === "create_note" && !args.to && target) return ask("createNote", target);
  if (checksVideo(toolName, args)) return say("checkVideo");
  const own = target ? undefined : ownQuestion(toolName);
  if (own) return say(own);
  const account = route?.connectorId === "mcp" && route.toolName ? route.catalogGroup : undefined;
  const tool = readableToolName(redactSecrets((account && route?.toolName) || toolName, secrets));
  const action = account ? accountToolName(account, tool) : tool;
  const asked = cardTitleText(clean(target ? `${action} → ${target}` : action));
  if (!account) return say(toolFrame(toolName), asked);
  return say("allow", `${escapeCardTitle(clean(account))} ${asked}`);
}

/** The tool after its account, without the app that both name: `Slack` and `Slack send message`. */
function accountToolName(account: string, tool: string): string {
  // What tells accounts of one app apart stands in parentheses after it.
  const names = account
    .replace(/ \(.*/, "")
    .toLowerCase()
    .split(/[\s_.-]+/);
  const endings = names.map((_, at) => names.slice(at).join(""));
  const words = tool.toLowerCase().split(" ");
  // `GitHub` can start a tool's name as one word or two.
  const own = words.findIndex((_, at) => endings.includes(words.slice(0, at).join("")));
  return words.slice(Math.max(own, 0)).join(" ");
}

function approvalDetail(
  toolName: string,
  args: Record<string, unknown>,
  reviewReason: string | undefined,
  batch: ToolBatch | undefined,
  secrets: string[],
  scopeLines: string[],
  inWords?: ReturnType<typeof calendarCard>,
  timeZone?: string,
  why?: WhyAsked,
): WordedText {
  // The question can cut its actions short, so each is whole or counted here.
  const scope = fittingLines(scopeLines, MAX_APPROVAL_DETAIL_LENGTH);
  const top = scope.map((line, index): string | WordedText => (index ? actionName(line) : line));
  if (reviewReason?.trim()) {
    // Each part is redacted before the card cuts it. A long reason leaves room for the rest.
    top.push(reasonWords(reviewReason, secrets, 1_000));
  } else if (why) {
    top.push(explanation(say(why)));
  }
  if (toolName === "create_space") {
    top.push(say("spaceApart"));
  }
  const groups: CardGroup[] = [];
  // A fetch carries data in its path and query, so the card shows the whole URL.
  const shown = (values: Record<string, unknown>) =>
    argumentRows(
      values,
      secrets,
      toolName === "attach_file" && args.screenshot === true
        ? ["name", "description"]
        : SITE_SENDING_TOOLS.has(toolName)
          ? ["url", "method", "headers", "body"]
          : undefined,
      toolName,
    );
  const value = batch ? args[batch.items] : undefined;
  const items = Array.isArray(value) ? value : batch?.acceptsSingle ? [value] : undefined;
  if (batch && Array.isArray(items)) {
    // An entry repeated back to back with the same action and arguments is shown once, with how
    // many times it runs; entries are compared as sent, since two raw names can read the same.
    const entries: Array<{
      key: string;
      name: string;
      args: Record<string, unknown>;
      runs: number;
    }> = [];
    for (const item of items) {
      const entry = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      const action = entry[batch.action];
      const raw = typeof action === "string" ? action.trim() : "";
      // Arguments the card cannot parse may still be read by the provider, so they show as written.
      const unparsed = unparsedArguments(item, batch);
      const entryArgs =
        unparsed === undefined
          ? objectArguments(entry[batch.arguments])
          : {
              "arguments (unreadable)":
                typeof unparsed === "string" ? unparsed : JSON.stringify(unparsed),
            };
      // The raw entry, as sent: arguments that cannot be shown all read as none.
      const key = JSON.stringify(item) ?? "";
      const previous = entries.at(-1);
      if (previous?.key === key) previous.runs++;
      else
        entries.push({
          key,
          name: raw
            ? batch.approvalScope
              ? connectionToolActionLabel(redactSecrets(raw, secrets))
              : readableToolName(redactSecrets(raw, secrets))
            : "…",
          args: entryArgs,
          runs: 1,
        });
    }
    // The title already names a lone named action that runs once, so its arguments need no heading.
    // An unnamed entry keeps its "…" heading, so the card shows the action is unknown.
    const single = entries.length === 1 && entries[0]?.runs === 1 && entries[0].name !== "…";
    // Every action and its destinations first, then each action's long text.
    const later: CardGroup[] = [];
    const drawn = entries
      .map((entry) => ({ ...entry, rows: shown(entry.args) }))
      // Named above, it needs a line here only for its values or how often it runs.
      .filter(({ runs, rows }) => !scope.length || runs > 1 || rows.length > 0);
    // Text moved down among actions of one name says by number which address above it goes to.
    const alike = new Map<string, { count: number; moved: boolean; at: number }>();
    for (const { name, rows } of drawn) {
      const same = alike.get(name) ?? { count: 0, moved: false, at: 0 };
      same.count++;
      same.moved ||= rows.some(({ rank }) => rank > 1);
      alike.set(name, same);
    }
    for (const { name, runs, rows } of drawn) {
      const same = alike.get(name)!;
      const number = same.count > 1 && same.moved ? ` #${++same.at}` : "";
      if (single) {
        groups.push({ rows });
        continue;
      }
      const heading = {
        heading: name,
        times: number + (runs > 1 ? ` ×${runs}` : ""),
        again: scope.length > 0,
      };
      const last = rows.filter(({ rank }) => rank > 1);
      const first = rows.filter(({ rank }) => rank <= 1);
      // Named above and again over its long text, it needs a line here only to say how often it runs.
      if (!scope.length || first.length || runs > 1) groups.push({ ...heading, rows: first });
      if (last.length) later.push({ ...heading, again: true, rows: last });
    }
    groups.push(...later);
  } else if (SITE_SENDING_TOOLS.has(toolName) && typeof args.url === "string" && args.url.trim()) {
    const redactedUrl = previewLine(redactSecrets(args.url, secrets));
    const method =
      typeof args.method === "string" && args.method.trim()
        ? previewLine(redactSecrets(args.method.trim().toUpperCase(), secrets))
        : undefined;
    top.push(method ? `${method} ${redactedUrl}` : redactedUrl);
    groups.push({ rows: argumentRows(args, secrets, ["headers", "body"], toolName) });
  } else if (toolName === "archive_bot") {
    // The tool takes the bot's name to be sure of the bot. Hidden here as in the question.
    const given = Object.entries(args).map(([key, value]) => [
      key,
      typeof value === "string" ? hidePrivate(value, secrets) : value,
    ]);
    const rows = shown(Object.fromEntries(given)).map((row) =>
      row.name === "Confirm name" ? { ...row, name: say("name") } : row,
    );
    groups.push({ rows: byRank(rows) });
  } else {
    top.push(...(inWords?.top ?? []));
    const told = Object.entries(args).filter(([key]) => isInstructions(toolName, key));
    for (const [, value] of told)
      top.push(...instructionWords(argumentText(redactLeaves(value, secrets))));
    const joined = joinedArgs(toolName, inWords?.rest ?? args, timeZone, secrets);
    top.push(...joined.top);
    // Steps stand in the order they run.
    if (joined.rows?.length) groups.push({ rows: joined.rows });
    const rest = { ...joined.rest };
    if (toolName === "generate_video" && typeof rest.durationSeconds === "number") {
      top.push(say("seconds", String(rest.durationSeconds)));
      delete rest.durationSeconds;
    }
    if (toolName === "shell" && typeof rest.cwd === "string" && typeof rest.command === "string") {
      rest.command = commandInFolder(rest.command, rest.cwd);
      delete rest.cwd;
    }
    const deletes = deletion(toolName, args);
    if (deletes) top.unshift(deletes.warning);
    const first = deletes ? [deletes.row] : (inWords?.rows ?? []);
    const drawn = (above: boolean) => shown(drawnArgs(toolName, rest, above));
    const rows = byRank([...drawn(true), ...first, ...drawn(false)]);
    if (rows.length) groups.push({ rows });
  }
  const left = scopeLines.length - scope.length;
  return cleanWords(cardText(top, groups, MAX_APPROVAL_DETAIL_LENGTH, left), (text) =>
    redactSecrets(text, secrets),
  );
}

/** Every argument under its name, since any one may name who or where a call reaches. */
function argumentRows(
  values: Record<string, unknown>,
  secrets: string[],
  keys = Object.keys(values),
  toolName = "",
): ValueRow[] {
  return byRank(
    keys.flatMap((key) => {
      const value = values[key];
      // Again as text, since a name inside an object can be a secret too.
      const text = redactSecrets(argumentText(redactLeaves(value, secrets)), secrets);
      if (!text) return [];
      // A key is redacted only as shown, so values are still read by their real keys.
      const name = previewLine(readableArgumentName(redactSecrets(key, secrets)));
      if (isInstructions(toolName, key)) return [];
      const row = valueRow(argumentName(toolName, key, name), text, typeof value !== "string");
      const word = valuePhrase(toolName, key, value);
      return [word ? { ...row, phrase: say(word) } : row];
    }),
  );
}

function argumentText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value) && value.every((item) => item === null || typeof item !== "object"))
    return value.map(String).join(", ");
  return JSON.stringify(value) ?? "";
}

/**
 * A tool or action name as words, since the card is read by people who never see tool names:
 * `GMAIL_FETCH_EMAILS` reads "Gmail fetch emails" and `createIssue` reads "Create issue".
 */
export function readableToolName(name: string): string {
  const words = unscopedConnectorToolName(name)
    // A connected server's tools carry our `mcp__` namespace, which means nothing to the reader.
    .replace(/^mcp__/, "")
    // An installed app's tools carry `installed__<installId>__`, whose id is no more readable.
    .replace(/^installed__.+?__/, "")
    // 카탈로그에서 연결한 서버와 그 계정의 slug도 읽을 수 없는 id다.
    .replace(/^integration-[0-9a-f]{8}(?:-[a-z0-9_-]+?)?__/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean);
  if (words.length === 0) return name;
  const text = words.join(" ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const UPPERCASE_ARGUMENT_WORDS = new Set(["id", "ids", "url", "urls"]);

/** An argument name as words: `max_results` reads "Max results". */
function readableArgumentName(key: string): string {
  return readableToolName(key)
    .split(" ")
    .map((word) => (UPPERCASE_ARGUMENT_WORDS.has(word.toLowerCase()) ? word.toUpperCase() : word))
    .join(" ");
}

/** A number written out as text, such as a coordinate, can be a secret the run keeps hidden. */
export function redactNumber(value: number, secrets: string[]): number | string {
  const text = String(value);
  const clean = redactSecrets(text, secrets);
  return clean === text ? value : clean;
}

/** Redacts every string and number inside a value, since JSON escaping could hide a secret from the card. */
function redactLeaves(value: unknown, secrets: string[]): unknown {
  if (typeof value === "string") return redactSecrets(value, secrets);
  if (typeof value === "number") return redactNumber(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactLeaves(item, secrets));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactLeaves(item, secrets)]),
    );
  return value;
}

/** A batch entry's arguments, as an object or a JSON string. */
function objectArguments(value: unknown): Record<string, unknown> {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

/**
 * A batch entry, or its arguments, when present but not an object even after parsing: what the
 * provider makes of it is unknown, so the card shows it as written. Undefined when readable or
 * empty.
 */
function unparsedArguments(item: unknown, batch: ToolBatch): unknown {
  if (item == null) return undefined;
  if (typeof item !== "object" || Array.isArray(item)) return item;
  const value = (item as Record<string, unknown>)[batch.arguments];
  if (value == null || (typeof value === "string" && !value.trim())) return undefined;
  if (Array.isArray(value)) return value.length ? value : undefined;
  if (typeof value === "object") return undefined;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return undefined;
    } catch {
      // Not JSON: shown as written.
    }
  }
  return value;
}

/** The secrets as written and escaped the way JSON writes them, since a card can show both. */
function asWritten(secrets: string[]): string[] {
  const forms = secrets.flatMap((secret) => {
    const escaped = JSON.stringify(secret).slice(1, -1);
    return [secret, escaped, escaped.replaceAll("/", "\\/")];
  });
  return [...new Set(forms)];
}

/** Leaves the question room for the action's name. */
const MAX_RECIPIENT_LENGTH = 400;

/**
 * What the question names after its arrow. Only a `to` says where a call goes: a subject there
 * would read as the recipient, as would an address in any other value. The rows below show those.
 * A tool may take the recipient under another name too, and which of the two it sends to is its
 * own choice, so the question names both.
 */
function questionTarget(args: Record<string, unknown>, secrets: string[]): string | undefined {
  const { to, title, collection, amount } = args;
  const shownAs = (value: unknown) =>
    typeof value === "object" && !Array.isArray(value) ? argumentText(value) : String(value);
  if (to != null && to !== "") {
    const named = EMAIL_TO_KEYS.flatMap((key) => args[key] ?? []).filter((it) => it !== "");
    const names = [...new Set(named.map(shownAs))];
    let shown = 0;
    for (let length = 0; shown < names.length; shown++) {
      length += names[shown]!.length + 1;
      if (shown && length > 201) break;
    }
    const more = shown < names.length ? ` +${names.length - shown}` : "";
    // Redacted before a cut can leave half a secret.
    const text = redactSecrets(names.slice(0, shown).join(","), secrets);
    return truncate(text, MAX_RECIPIENT_LENGTH) + more;
  }
  const other = shownAs([title, collection, amount].find((it) => it != null && it !== "") ?? "");
  // Also with the wide `＠` of East Asian keyboards.
  return /\S@\S/.test(other.normalize("NFKC")) ? undefined : other;
}

export function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${sliceWellFormed(value, maxLength)}…` : value;
}

/**
 * Hides secrets and personal numbers in text that a card is about to write out or cut: after that,
 * the card no longer finds them as they were written. `found` holds those of the whole call.
 */
export function hidePrivate(
  text: string,
  secrets: string[],
  found: SensitiveFinding[] = findSensitiveArgs({ text }),
): string {
  const hidden = hideInText(text, found, secrets);
  // What is left around a secret can read as a password that the whole text did not.
  return hidden === text ? text : hideInText(hidden, findSensitiveArgs({ text: hidden }));
}

/**
 * The name of a saved item or of whoever is called, in a question. It can bring characters that
 * turn the site or number beside it around, or push it off the card.
 */
export const nameInTitle = (name: string, secrets: string[]) =>
  truncate(previewLine(hidePrivate(name, secrets)), 120);

function outgoingDraftForApproval(
  options: { outgoingDraft?: ConnectorTool["outgoingDraft"]; batch?: ToolBatch },
  args: Record<string, unknown>,
  secrets: string[],
) {
  if (options.outgoingDraft) return previewOutgoingDraft(options.outgoingDraft, args, secrets);
  const batch = options.batch;
  if (!batch?.outgoingDrafts) return undefined;
  const { items, action, arguments: argumentKey } = batch;
  for (const [operation, descriptor] of Object.entries(batch.outgoingDrafts)) {
    const path = { items, action, arguments: argumentKey, operation };
    const entry = draftBatchEntry(args, path);
    if (entry) {
      const draft = previewOutgoingDraft(descriptor, entry.args, secrets);
      return draft && { ...draft, batch: path };
    }
  }
  return undefined;
}

function draftKeys(
  descriptor: NonNullable<ConnectorTool["outgoingDraft"]>,
  args: Record<string, unknown>,
): OutgoingDraft["keys"] {
  if (descriptor.kind === "post") {
    // A new post has no reply key at all, so editing it can never add one.
    const { replyTo, ...keys } = descriptor.keys;
    return replyTo && Object.hasOwn(args, replyTo) ? { ...keys, replyTo } : keys;
  }
  return descriptor.recipientAlias && !Object.hasOwn(args, descriptor.keys.to)
    ? { ...descriptor.keys, to: descriptor.recipientAlias }
    : descriptor.keys;
}

function matchesDefault(expected: string | boolean | readonly [], value: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(value) && value.length === 0;
  return value === expected;
}

function previewOutgoingDraft(
  descriptor: NonNullable<ConnectorTool["outgoingDraft"]>,
  args: Record<string, unknown>,
  secrets: string[],
) {
  const { kind, source, defaults = {} } = descriptor;
  const keys = draftKeys(descriptor, args);
  const editable = new Set(Object.values(keys));
  const preserved = new Set(descriptor.preservedKeys ?? []);
  // Attachments, extra recipients, formatting and other options stay on the full approval card.
  if (
    Object.entries(args).some(([key, value]) => {
      if (editable.has(key)) return false;
      if (Object.hasOwn(defaults, key) && matchesDefault(defaults[key]!, value)) return false;
      if (preserved.has(key)) {
        if (typeof value === "boolean") return false;
        if (
          typeof value === "string" &&
          value.length > 0 &&
          value === redactSecrets(value, secrets)
        )
          return false;
      }
      return true;
    })
  )
    return undefined;
  const rawTo = keys.to ? args[keys.to] : undefined;
  const to =
    kind === "email" && Array.isArray(rawTo) && rawTo.length === 1 && typeof rawTo[0] === "string"
      ? rawTo[0]
      : rawTo;
  const values = {
    kind,
    ...(keys.to ? { to } : {}),
    body: kind === "email" && !Object.hasOwn(args, keys.body) ? "" : args[keys.body],
    ...(keys.subject ? { subject: args[keys.subject] } : {}),
    ...(keys.replyTo ? { replyTo: args[keys.replyTo] } : {}),
  };
  // The full card shows the signs that turn text around, which a field to edit cannot.
  if (typeof to === "string" && to !== previewLine(to)) return undefined;
  // A redacted preview must never stand in for the exact message the person reviews.
  if (
    Object.values(values).some(
      (value) => typeof value === "string" && value !== redactSecrets(value, secrets),
    )
  )
    return undefined;
  const replyLink =
    descriptor.kind === "post" && descriptor.postLink && typeof values.replyTo === "string"
      ? `${descriptor.postLink}${encodeURIComponent(values.replyTo)}`
      : undefined;
  return OutgoingDraft.safeParse({ source, keys, values, ...(replyLink ? { replyLink } : {}) })
    .data;
}
