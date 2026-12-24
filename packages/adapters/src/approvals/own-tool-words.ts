import type { BuiltinToolName } from "@rakazo/contracts";
import { isBuiltinToolName } from "@rakazo/contracts";
import type { CardPhrase, WordedText } from "@rakazo/core";
import { CARD_PHRASES, joinWords, say } from "@rakazo/core";
import { hostScreenAction } from "../computers/screens/host-screen.js";
import type { ValueRow } from "./card-rows.js";
import { valueRow } from "./card-rows.js";

/** Argument names that mean the same in every tool. A `To` can be a person or a date. */
const ARGUMENT_PHRASES: CardPhrase[] = ["command", "name", "cc", "bcc", "subject", "body"];
/** And in every built-in tool. A connected app names its own arguments. */
const OWN_PHRASES: CardPhrase[] = [
  ...ARGUMENT_PHRASES,
  ...(["text", "title", "description", "reason", "headers", "kind"] as const),
];
/** What built-in tools call by another name than the card. */
const OWN_NAMES: Partial<Record<BuiltinToolName, Record<string, CardPhrase>>> = {
  send_email: { to: "to", inReplyTo: "reply" },
  draft_mac_mail: { to: "to" },
  send_mac_message: { chat: "to" },
  generate_image: { prompt: "description", use_attached_images: "attachment", images: "image" },
  generate_video: { prompt: "description" },
  delete_shared_memory: { path: "name" },
};
/** What built-in tools ask. A call that names where it goes asks about that. */
const OWN_QUESTIONS: Partial<Record<BuiltinToolName, CardPhrase>> = {
  shell: "runShell",
  generate_image: "generateImage",
  generate_video: "generateVideo",
  send_mac_message: "sendMacMessage",
  forget_memory: "forgetMemory",
  delete_email: "deleteEmail",
  claim_email_address: "claimEmail",
  feedback: "sendFeedback",
};
/** What built-in tools delete for good, and the arguments that name it, the deciding one first. */
const DELETIONS: Partial<Record<BuiltinToolName, { kind: CardPhrase; named: string[] }>> = {
  // An id tells nobody which email it is, so the question goes without.
  delete_email: { kind: "emailTrigger", named: [] },
  delete_shared_memory: { kind: "memoryDocument", named: ["path"] },
  forget_secret: { kind: "secret", named: ["name"] },
  skill_delete: { kind: "skill", named: ["skillId", "name"] },
  remove_mcp_server: { kind: "mcpServer", named: ["name"] },
};

/** What the card calls the argument `key`, which reads `name`, if it has a word for it. */
export function argumentPhrase(toolName: string, key: string, name: string) {
  const own = isBuiltinToolName(toolName);
  const names = new Map(Object.entries((own && OWN_NAMES[toolName]) || {}));
  const phrases = own ? OWN_PHRASES : ARGUMENT_PHRASES;
  return names.get(key) ?? phrases.find((phrase) => CARD_PHRASES[phrase] === name);
}

/** A value that is one of the card's own words. */
export function valuePhrase(toolName: string, key: string, value: unknown): CardPhrase | undefined {
  if (typeof value === "boolean") return value ? "yes" : "no";
  const kind = toolName === "feedback" && key === "kind";
  return kind && (value === "bug" || value === "feedback") ? value : undefined;
}

export const CHECK_VIDEO = "Check video";
/** With only a job, the tool makes nothing: it looks up a video already asked for. */
export const checksVideo = (toolName: string, args: Record<string, unknown>) =>
  toolName === "generate_video" && args.prompt === undefined && args.jobId !== undefined;

export const ownQuestion = (toolName: string) =>
  isBuiltinToolName(toolName) ? OWN_QUESTIONS[toolName] : undefined;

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
