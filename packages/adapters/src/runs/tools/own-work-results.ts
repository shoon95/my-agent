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
  "set_phone_alarm",
  "start_phone_timer",
  "open_phone_clock",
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
    return staysLocal(String(args.command ?? args.cmd ?? ""));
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

const LOCAL_COMMANDS = new Set(
  (
    "basename cal cat cd cmp cp cut date df diff dirname du echo expr false file grep head jq ls " +
    "mkdir mv nl paste printf pwd realpath rm rmdir seq sleep sort stat tail tee test touch tr " +
    "tree true uniq wc which"
  ).split(" "),
);

/**
 * Whether a shell command only works on what is already on this computer: every command in it is
 * one of the plain ones above. Anything else, such as a script, may have read from the network,
 * and so may a link, a device or a substitution. So does quoting `shellWords` does not follow:
 * a comment, a here-document, `$'…'`. A chat that keeps its replies' tool results asks after any
 * command, so counting too much here asks no more often than that.
 */
function staysLocal(command: string): boolean {
  if (/:\/\/|\/dev\/(?:tcp|udp)|[`#]|<<|\$[('"]/.test(command)) return false;
  const redirects = /(?:(?<!\d)\d)?(?:>>?|<)(?:&\d|[ \t]*[\w./~-]+)/g;
  const words = shellWords(command.replace(redirects, ""));
  return (
    words?.every(({ value, commandStart }) => !commandStart || LOCAL_COMMANDS.has(value)) ?? false
  );
}
