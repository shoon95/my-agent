import type { BuiltinToolName } from "@rakazo/contracts";
import { isBuiltinToolName } from "@rakazo/contracts";
import type { CardPhrase, WordedText } from "@rakazo/core";
import { CARD_PHRASES, joinWords, redactSecrets, say, writesRoutinePrompt } from "@rakazo/core";
import { urlSite } from "@rakazo/core/egress";
import { hostScreenAction } from "../computers/screens/host-screen-action.js";
import type { ValueRow } from "./card-rows.js";
import { valueRow } from "./card-rows.js";
import { newRoutineWords } from "./routine-words.js";
import { urlHost } from "./url-host.js";

/** Argument names that mean the same in every tool. A `To` can be a person or a date. */
const ARGUMENT_PHRASES: CardPhrase[] = [
  "command",
  "name",
  "cc",
  "bcc",
  "subject",
  "body",
  "text",
  "title",
  "amount",
];
/** And in every built-in tool. A connected app names its own arguments. */
const OWN_PHRASES: CardPhrase[] = [
  ...ARGUMENT_PHRASES,
  ...(["description", "reason", "headers", "kind"] as const),
  ...(["bot", "group", "skill", "routine", "message", "file", "model", "priority"] as const),
];
/** An id that stands alone, without the name of what it belongs to. */
const ID: WordedText = { text: "ID", marks: [] };
/** What built-in tools call by another name than the card. */
const OWN_NAMES: Partial<Record<BuiltinToolName, Record<string, CardPhrase | WordedText>>> = {
  send_email: { to: "to", inReplyTo: "reply", attachments: "attachment" },
  launch_app: { application: "name" },
  draft_mac_mail: { to: "to" },
  send_mac_message: { chat: "to" },
  generate_image: { prompt: "description", use_attached_images: "attachment", images: "image" },
  generate_video: { prompt: "description", jobId: ID },
  delete_shared_memory: { path: "name" },
  delete_email: { ids: ID },
  forget_memory: { entity: "category" },
  save_memory: { content: "text" },
  remember: { content: "text", path: "file" },
  write_file: { content: "text", path: "file" },
  spawn_bot: { instructions: "instructions", prompt: "message" },
  skill_create: { content: "instructions", body: "instructions" },
  skill_update: { content: "instructions", body: "instructions" },
  attach_file: { path: "file" },
  message_bot: { confirm_name: "name", files: "file" },
  ticket_create: { ownerBotId: "owner" },
  service_call: { service: "name", query: "input" },
  cloud_agent_launch: {
    ...{ prompt: "instructions", openPr: "pullRequest", images: "image" },
    repository: say("eventField", "repository"),
  },
  cloud_agent_reply: { prompt: "message", images: "image" },
  schedule_cancel: { bot_name: "bot" },
  schedule_create: {
    ...{ prompt: "instructions", inChat: "inChat", timezone: "timeZone" },
    ...{ cron: "schedule", runAt: "runAt", startAt: "starts", endAt: "ends" },
    ...{ on: "triggers", contains: "onlyContains", paths: "file" },
  },
};
/** What built-in tools ask. A call that names where it goes asks about that. */
const OWN_QUESTIONS: Partial<Record<BuiltinToolName, CardPhrase>> = {
  shell: "runShell",
  browser_act: "usePage",
  computer_act: "useBotComputer",
  launch_app: "openBotApp",
  generate_image: "generateImage",
  generate_video: "generateVideo",
  send_mac_message: "sendMacMessage",
  forget_memory: "forgetMemory",
  delete_email: "deleteEmail",
  claim_email_address: "claimEmail",
  feedback: "sendFeedback",
};
/** Built-in tools whose names apps know, and put in the question in their own words. */
const NAMED_TOOLS: ReadonlySet<string> = new Set<BuiltinToolName>([
  ...(["attach_file", "save_memory", "schedule_create", "ticket_create", "message_bot"] as const),
  ...(["cloud_agent_launch", "cloud_agent_reply", "cloud_agent_cancel"] as const),
  "skill_create",
]);
/** What built-in tools delete for good, and the arguments that name it, the deciding one first. */
const DELETIONS: Partial<Record<BuiltinToolName, { kind: CardPhrase; named: string[] }>> = {
  // An id tells nobody which email it is, so the question goes without.
  delete_email: { kind: "emailTrigger", named: [] },
  delete_shared_memory: { kind: "memoryDocument", named: ["path"] },
  forget_secret: { kind: "secret", named: ["name"] },
  skill_delete: { kind: "skill", named: ["skillId", "name"] },
  remove_mcp_server: { kind: "mcpServer", named: ["name"] },
  schedule_cancel: { kind: "routine", named: ["routineId", "name"] },
};

/** What connected apps call who a call reaches. A bare `To` can also be a date. */
const APP_RECIPIENT = /^(?:recipients?|to)(?: (?:emails?|address(?:es)?))$|^recipients?$/i;

/** And when it happens. */
const APP_TIME = /^(start|end)(?: (?:date ?time|date|time|at))?$/i;

/** What the card calls the argument `key`, which reads `name`. */
export function argumentName(toolName: string, key: string, name: string): string | WordedText {
  const own = isBuiltinToolName(toolName);
  const given = new Map(Object.entries((own && OWN_NAMES[toolName]) || {})).get(key);
  if (given) return typeof given === "string" ? say(given) : given;
  if (!own && APP_RECIPIENT.test(name)) return say("to");
  const time = own ? undefined : APP_TIME.exec(name)?.[1];
  if (time) return say(time.toLowerCase() === "start" ? "starts" : "ends");
  const phrases = own ? OWN_PHRASES : ARGUMENT_PHRASES;
  // `Bot ID` is the id of a bot.
  const [, of = name, id = ""] = (own && /^(.+)( ID)$/.exec(name)) || [];
  const phrase = phrases.find((phrase) => CARD_PHRASES[phrase] === of);
  return phrase ? joinWords([say(phrase), id]) : name;
}

/** Drawn above the rest, since a small screen folds what is below: what to do, and for which bot. */
const ABOVE = ["schedule_create name", "schedule_cancel bot_name"];
export const drawnArgs = (toolName: string, args: Record<string, unknown>, above: boolean) =>
  Object.fromEntries(
    Object.entries(args).filter(([key]) => ABOVE.includes(`${toolName} ${key}`) === above),
  );

/** The values of built-in tools that are words of the card. */
const OWN_VALUES = new Map<string, CardPhrase[]>([
  ["feedback kind", ["bug", "feedback"]],
  ["ticket_create priority", ["low", "normal", "high", "urgent"]],
]);

/** A value that is one of the card's own words. */
export function valuePhrase(toolName: string, key: string, value: unknown): CardPhrase | undefined {
  if (typeof value === "boolean") return value ? "yes" : "no";
  return OWN_VALUES.get(`${toolName} ${key}`)?.find((it) => it === value);
}

export const CHECK_VIDEO = "Check video";
/** With only a job, the tool makes nothing: it looks up a video already asked for. */
export const checksVideo = (toolName: string, args: Record<string, unknown>) =>
  toolName === "generate_video" && args.prompt === undefined && args.jobId !== undefined;

export const ownQuestion = (toolName: string) =>
  isBuiltinToolName(toolName) ? OWN_QUESTIONS[toolName] : undefined;

/** What a paid service may cost at most, which its question says, or a row where it cannot. */
const mostCost = (toolName: string, { service, max_cost_usd }: Record<string, unknown>) =>
  toolName === "service_call" && service && typeof max_cost_usd === "number"
    ? `$${max_cost_usd}`
    : undefined;

/**
 * What a call that spends money, uses a secret or makes a routine asks. `named` makes a name safe for it. `hide`
 * goes first on an address, whose site is in small letters, where a search misses a secret.
 */
export function usingQuestion(
  toolName: string,
  args: Record<string, unknown>,
  named: (name: string) => string,
  hide: (text: string) => string,
): WordedText | undefined {
  if (toolName === "schedule_create" && args.name)
    return say("createRoutine", named(String(args.name)));
  const cost = mostCost(toolName, args);
  if (cost) return say("paidService", named(String(args.service)), cost);
  const site = toolName === "secret_request" ? urlSite(hide(String(args.url))) : undefined;
  if (!site || !args.name) return undefined;
  return say("secretRequest", named(site), named(String(args.name)));
}

/** Built-in tools whose values are commands, addresses and page parts, which few people can read. */
const TECHNICAL_TOOLS: ReadonlySet<string> = new Set<BuiltinToolName>([
  ...(["browser_navigate", "browser_act", "computer_act", "open_path", "launch_app"] as const),
  ...(["web_fetch", "shell", "sandbox", "user_computer_shell", "user_computer_act"] as const),
]);

/** Whether no value of a call stays in sight, whatever it is called. */
export const isTechnical = (toolName: string) => TECHNICAL_TOOLS.has(toolName);

/** The whole host of a page the bot opens, since a part of it can pass for another site. */
export function pageHost(
  toolName: string,
  args: Record<string, unknown>,
  secrets: string[],
): string | undefined {
  const target =
    toolName === "browser_navigate" ? args.url : toolName === "open_path" ? args.path : undefined;
  return urlHost(target, secrets);
}

/** The frame around the name of a tool. Apps word the name too where they know it. */
export const toolFrame = (toolName: string): CardPhrase =>
  NAMED_TOOLS.has(toolName) ? "allowOwn" : isBuiltinToolName(toolName) ? "allowTool" : "allow";

/** What a call says in several arguments, as one row of its card, and the arguments left. */
export function joinedArgs(
  toolName: string,
  args: Record<string, unknown>,
  accountZone: string | undefined,
  secrets: string[],
): { top: WordedText[]; rows?: ValueRow[]; rest: Record<string, unknown> } {
  const without = (key: string) =>
    Object.fromEntries(Object.entries(args).filter(([name]) => name !== key));
  const { url, method } = args;
  if (toolName === "secret_request" && typeof url === "string" && typeof method === "string")
    return { top: [], rest: { ...without("method"), url: `${method} ${url}` } };
  if (mostCost(toolName, args)) return { top: [], rest: without("max_cost_usd") };
  if (toolName === "schedule_create") return newRoutineWords(args, accountZone, secrets);
  if ((toolName === "browser_act" || toolName === "computer_act") && Array.isArray(args.actions)) {
    // How long it waits for the screen, and whether it looks again, change nothing.
    const { actions, observe: _, settle_ms: __, ...rest } = args;
    const redact = (text: string) => redactSecrets(text, secrets);
    return { top: [], rows: (actions as unknown[]).map((step) => pageStep(step, redact)), rest };
  }
  return { top: [], rest: args };
}

/** For a tool that deletes something for good: its name, and what the card says above the values. */
export function deletion(
  toolName: string,
  args: Record<string, unknown>,
): { name?: string; warning: WordedText; row: ValueRow } | undefined {
  const deletes = isBuiltinToolName(toolName) ? DELETIONS[toolName] : undefined;
  if (!deletes) return undefined;
  const { kind, named } = deletes;
  const name = named.map((key) => args[key]).find((value) => typeof value === "string" && value);
  return {
    ...(name ? { name: String(name) } : {}),
    warning: say("forGood"),
    row: { ...valueRow(say("kind"), CARD_PHRASES[kind]), phrase: say(kind) },
  };
}

type Step = Record<string, unknown>;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** Spaces and line breaks at the ends of what is typed show only in quotes. */
const quoted = (text: unknown) => JSON.stringify(String(text ?? ""));
const ARROWS: Record<string, string> = { up: "↑", down: "↓", left: "←", right: "→" };

/** What each kind of step on the person's screen does, and what it types, presses or picks. */
const SCREEN_STEPS = new Map<unknown, (step: Step) => [CardPhrase, (string | WordedText)?]>([
  ["click", () => ["click"]],
  ["type", ({ text }) => ["typeText", quoted(text)]],
  ["set", ({ value }) => ["change", quoted(value)]],
  ["key", ({ modifiers, key }) => ["pressKey", [...list(modifiers), key].join("+")]],
  ["scroll", ({ direction }) => ["scroll", ARROWS[String(direction)] ?? ""]],
  ["menu", ({ path }) => ["menuBar", list(path).join(" > ")]],
  ["wait", ({ ms }) => ["wait", say("seconds", String(Number(ms ?? 0) / 1_000))]],
]);

/** The call as it runs, with its texts hidden. What a step does is never hidden. */
export function hiddenArgs(
  toolName: string,
  args: Record<string, unknown>,
  hide: <T>(node: T) => T,
): Record<string, unknown> {
  const { actions } = args;
  if (toolName !== "user_computer_act" || !Array.isArray(actions)) return hide(args);
  const steps = actions.map((value) => {
    const { data } = hostScreenAction.safeParse(value);
    return data ? { ...hide(data), kind: data.kind } : hide(value);
  });
  return { ...hide(args), actions: steps };
}

/** A step under the name of what it does and where: `Type text [5]`. A click has only a place. */
export function screenStep(value: unknown, redact: (text: string) => string): ValueRow {
  // What runs drops values its kind does not take, so the card leaves them out too.
  const { data = value } = hostScreenAction.safeParse(value);
  const step = (data && typeof data === "object" ? data : {}) as Step;
  const { kind, element, x, y } = step;
  const at = element !== undefined ? `[${element}]` : x !== undefined ? `${x},${y}` : "";
  const [phrase, does] = SCREEN_STEPS.get(kind)?.(step) ?? [];
  const name = phrase ? say(phrase) : String(kind);
  if (does === undefined) return valueRow(name, redact(at));
  const named = at ? joinWords([name, ` ${redact(at)}`]) : name;
  return typeof does === "string"
    ? valueRow(named, redact(does))
    : { ...valueRow(named, does.text), phrase: does };
}

const PAGE_STEPS = new Map<unknown, CardPhrase>([
  ...(["fill", "type"] as const).map((kind) => [kind, "typeText"] as const),
  ...([
    ["click", "click"],
    ["key", "pressKey"],
    ["scroll", "scroll"],
  ] as const),
  ...([
    ["wait", "wait"],
    ["upload", "attachment"],
  ] as const),
]);

/**
 * A step on the bot's own page or screen: what it does and where, then what it types, presses or
 * attaches. A value without a place here stands under its own key, so the card leaves none out.
 */
function pageStep(value: unknown, redact: (text: string) => string): ValueRow {
  if (!value || typeof value !== "object") return valueRow("", redact(JSON.stringify(value) ?? ""));
  const { kind, ref, x, y, text, key, modifiers, paths, direction, ms, ...others } = value as Step;
  const phrase = PAGE_STEPS.get(kind);
  const at = ref ? `[${ref}]` : x !== undefined || y !== undefined ? `${x},${y}` : "";
  const does = [
    at,
    text === undefined ? "" : quoted(text),
    [...list(modifiers), ...(key === undefined ? [] : [key])].join("+"),
    list(paths).join(", "),
    direction === undefined ? "" : (ARROWS[String(direction)] ?? String(direction)),
    ms === undefined ? "" : `${ms} ms`,
    ...Object.entries(others).map(([name, given]) => `${name}: ${JSON.stringify(given)}`),
  ];
  return valueRow(
    phrase ? say(phrase) : redact(String(kind)),
    redact(does.filter(Boolean).join(" ")),
  );
}

/** What a bot is told to do, which cards never show. */
export function isInstructions(toolName: string, key: string): boolean {
  if (key === "instructions") return isBuiltinToolName(toolName);
  const name = argumentName(toolName, key, "");
  return typeof name !== "string" && name.marks[0]?.say === "instructions";
}

/** Whether the call's card leaves out instructions, so that something else must say what they do. */
export function hidesInstructions(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName === "schedule_update") return writesRoutinePrompt(args);
  if (toolName === "create_child_routine") return Boolean(args.prompt);
  return Object.entries(args).some(
    ([key, value]) => Boolean(value) && isInstructions(toolName, key),
  );
}
