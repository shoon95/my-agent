import { USER_COMPUTER_SHELL_TOOL } from "../../computers/host/user-computer-tools.js";
import { shellWords } from "../../providers/computer/desktop/desktop-command-guard.js";

/**
 * Tools whose results nobody outside wrote: the bot's own files, usage and routine notes, and
 * confirmations of what it made, changed or sent. Like every result `toolResultTaintsRun` names
 * they taint the run that reads them, but they leave no mark on its messages for later turns. A
 * new tool's results do.
 */
const OWN_WORK_RESULT_TOOLS = new Set([
  "attach_file",
  "list_files",
  "read_file",
  "user_computer_list",
  "read_usage",
  "routine_items",
  "generate_image",
  "generate_video",
  "create_calendar_event",
  "create_reminder",
  "complete_reminder",
  "create_note",
  "draft_mac_mail",
  "send_mac_message",
  "save_collection",
  "suggest_approval_rule",
  "remove_mcp_server",
  // The other bot's or helper's own words come with a run they start, which `inputIsOutside` checks.
  "handoff_to_bot",
  "message_bot",
  "post_to_group",
  "run_subagent",
  // Marks what the stopped helper had already done itself.
  "stop_subagent",
  "archive_bot",
  "create_child_routine",
  "create_group",
  "create_space",
  "organize_bot",
  "set_child_bot_model",
  "set_child_instructions",
  "spawn_bot",
  "update_bot",
  "update_group",
  "forget_memory",
  "forget_secret",
]);

const ownWords = new WeakMap<object, boolean>();

/** Records whether this server wrote every word of an answer; an outside service's error is not its. */
export function ownAnswer<T extends object>(answer: T, own = true): T {
  ownWords.set(answer, own);
  return answer;
}

/** Whether a call's result holds nothing from outside, so later turns need no mark. */
export function resultIsOwnWork(
  tool: string,
  args: Record<string, unknown>,
  result?: unknown,
): boolean {
  // Decided by the command alone: what it fetched may be in a file rather than in its output.
  if (tool === "shell" || tool === USER_COMPUTER_SHELL_TOOL)
    return !fetches(String(args.command ?? args.cmd ?? ""));
  const answer = typeof result === "object" && result !== null ? result : undefined;
  return (
    (answer && ownWords.get(answer)) ??
    (OWN_WORK_RESULT_TOOLS.has(tool) || (answer !== undefined && saysNothing(answer)))
  );
}

/** An answer without text, like an empty list. A key that is no plain word could be the text. */
function saysNothing(value: unknown): boolean {
  if (typeof value === "string") return value === "" || value === "ok";
  if (typeof value !== "object" || value === null) return true;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.entries(value).every(([key, held]) => /^\w+$/.test(key) && saysNothing(held));
}

// What may stand before the command: `sudo`, `FOO=1`, `timeout 10`, `then`, `python3 -m`.
const LEADING_WORD =
  /^(?:\w+=[\s\S]*|-.+|\d+[a-z]?|sudo|env|command|exec|time|timeout|nohup|xargs|if|then|else|while|until|do|!|\{|python3?)$/;
const FETCHING_COMMANDS = new Set("curl wget gh ssh scp sftp rsync lynx w3m".split(" "));
const NPM = "add audit ci dlx i info install outdated search show up update upgrade view";
const PIP = "download index install search";
const FETCHING_SUBCOMMANDS = new Map(
  Object.entries({
    git: "clone fetch pull ls-remote submodule",
    npm: NPM,
    pnpm: NPM,
    pip: PIP,
    pip3: PIP,
  }).map(([command, names]) => [command, new Set(names.split(" "))]),
);
// Options before a subcommand that take the next word: `git -C repo`, `npm --prefix app`.
const OPTION_WITH_VALUE = /^-(?:[cCF]|-(?:prefix|filter|dir))$/;

/**
 * Whether a shell command reads from the network: it names a link or runs a tool that does. A
 * script that fetches, or a file fetched earlier, is not looked into. Outside words can have a
 * bot run a command made to be slow to read, so each step here reads it once, front to back.
 */
function fetches(command: string): boolean {
  if (command.includes("://")) return true;
  // A line that ends in a backslash goes on in the next one.
  const joined = command
    .replaceAll("\r\n", "\n")
    .replace(/\\([\s\S])/g, (escaped, next) => (next === "\n" ? "" : escaped));
  const typed = withoutWrittenLines(joined);
  const inner = [
    ...typed
      .split("$(")
      .slice(1)
      .map((rest) => rest.split(")", 1)[0]),
    ...[...typed.matchAll(/(?<!\\)`([^`]*)`/g)].map((found) => found[1]),
    // `sh -c '…'`
    ...[...typed.matchAll(/\s-\w*c\s+(["'])([\s\S]*?)\1/g)].map((found) => found[2]),
  ];
  return [typed, ...inner].some((script) => simpleCommands(script ?? "").some(runsFetchingTool));
}

function runsFetchingTool(words: string[]): boolean {
  let at = words.findIndex((word) => !LEADING_WORD.test(word));
  const command = words[at]?.split("/").at(-1) ?? "";
  if (FETCHING_COMMANDS.has(command)) return true;
  at += 1;
  while (words[at]?.startsWith("-")) at += OPTION_WITH_VALUE.test(words[at] ?? "") ? 2 : 1;
  return FETCHING_SUBCOMMANDS.get(command)?.has(words[at] ?? "") ?? false;
}

/** Leaves out the lines a heredoc writes to a file. The ones a shell reads from it are run. */
function withoutWrittenLines(command: string): string {
  const lines = command.split("\n");
  const lastAt = new Map(lines.map((line, at) => [line.trim(), at]));
  const kept: string[] = [];
  let end: string | undefined;
  for (const [at, line] of lines.entries()) {
    if (end !== undefined) {
      if (line.trim() === end) end = undefined;
      continue;
    }
    kept.push(line);
    if (/(?:^|[\s;&|(/])(?:ba|da|z)?sh(?:\s|$)/.test(line)) continue;
    const marker = /<<-?\s*(["']?)(\w+)\1/.exec(line)?.[2];
    if (marker && (lastAt.get(marker) ?? 0) > at) end = marker;
  }
  return kept.join("\n");
}

/** The words of each command in a script. */
function simpleCommands(script: string): string[][] {
  const words = shellWords(script);
  // A quote is left open, as by a comment's "it's".
  if (!words) return script.split(/[\n;&|()]+/).map((part) => part.trim().split(/\s+/));
  const commands: string[][] = [];
  for (const { value, commandStart } of words) {
    if (commandStart) commands.push([]);
    commands.at(-1)?.push(value);
  }
  return commands;
}
