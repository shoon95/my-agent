import type { ConnectorTool } from "@rakazo/adapter-kit";
import type { ToolActivityStep, ToolActivityStepKind } from "@rakazo/contracts";
import { batchActions, humanizeToolName } from "@rakazo/core";
import { FIND_TOOL, USE_TOOL } from "../../../tools/builtin.tool-definition.js";
import { isLazyCatalogControlRoute } from "../../../tools/lazy-tool-catalog.js";
import { sanitizeSensitiveText } from "../pi-runtime-errors.js";
import { clipToolResultText } from "../pi-runtime-limits.js";

const ACTIVITY_DETAIL_LIMIT = 90;

const MAX_STEP_ACTIONS = 3;
const STEP_ACTION_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * What a call's steps show: the actions a batch runs, else the tool's label. Empty when neither
 * applies, so callers fall back to the tool name.
 */
export function connectorStepNames(tool: ConnectorTool | undefined, args: unknown): string[] {
  const actions = batchStepActions(tool, args);
  if (actions.length > 0) return actions;
  return tool?.label ? [tool.label] : [];
}

/** The model writes these names, so show only a few that look like tool names. */
function batchStepActions(tool: ConnectorTool | undefined, args: unknown): string[] {
  if (!tool?.batch) return [];
  const { actions, complete } = batchActions(tool.batch, args);
  if (!complete || actions.length > MAX_STEP_ACTIONS) return [];
  if (!actions.every((action) => STEP_ACTION_NAME.test(action))) return [];
  return actions.map(humanizeToolName);
}

/** One human-readable line describing a tool call, shown live in the thread. */
export function describeToolActivity(
  toolName: string,
  args: unknown,
  findTool?: (name: string) => ConnectorTool | undefined,
): string {
  const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  if (toolName === USE_TOOL)
    return describeToolActivity(String(record.name), record.arguments, findTool);
  const tool = findTool?.(toolName);
  const actions = batchStepActions(tool, args);
  if (actions.length > 0) return `Using ${actions.join(", ")}`;
  if (tool?.label) return tool.label;
  if (toolName === FIND_TOOL) return "Finding a tool";
  if (toolName === "shell") return "Running a command";
  if (toolName === "user_computer_shell") return "Running on your computer";
  if (toolName === "user_computer_observe") return `Looking at ${detail(record.app)}`;
  if (toolName === "user_computer_act") return `Using ${detail(record.app)}`;
  if (toolName === "read_file") return "Reading a file";
  if (toolName === "write_file") return "Writing a file";
  if (toolName === "list_files") return "Checking files";
  if (toolName === "attach_file")
    return record.screenshot === true ? "Attaching a screenshot" : "Attaching a file";
  if (toolName === "open_path") return "Opening a file";
  if (toolName === "render_plot") return "Rendering a chart";
  if (toolName === "show_products") return "Showing products";
  if (toolName === "show_directions") return "Showing directions";
  if (toolName === "save_page") {
    if (record.help === true) return "Reading the page kit reference";
    return record.list === true ? "Checking your pages" : "Writing the page code";
  }
  if (toolName === "add_mcp_server") return `Connecting MCP server: ${detail(record.name)}`;
  if (toolName === "remove_mcp_server") return `Removing MCP server: ${detail(record.name)}`;
  if (toolName === "computer_observe") return "Looking at the screen";
  if (toolName === "browser_navigate") return pageActivity("Opening page", record.url);
  if (toolName === "browser_snapshot") return "Reading the page";
  if (toolName === "browser_act") return "Using the page";
  if (toolName === "computer_act") return "Operating the computer";
  if (toolName === "run_subagent") return `Delegating to helper: ${detail(record.name)}`;
  if (toolName === "create_space") return `Creating space: ${detail(record.name)}`;
  if (toolName === "list_fleet") return "Checking your bots";
  if (toolName === "create_group") return `Creating group: ${detail(record.name)}`;
  if (toolName === "update_group")
    return `Updating group: ${detail(record.group_name ?? record.name)}`;
  if (toolName === "organize_bot") return "Organizing the sidebar";
  if (toolName === "set_child_instructions") return "Rewriting a bot's instructions";
  if (toolName === "set_child_bot_model") return "Setting a bot's model";
  if (toolName === "create_child_routine") return `Scheduling routine: ${detail(record.name)}`;
  if (toolName === "remember") return "Saving a note to memory";
  if (toolName === "recall_memory" && record.past === true)
    return record.query ? "Searching memory archive" : "Reading memory archive";
  if (toolName === "delete_shared_memory") return `Deleting shared memory: ${detail(record.path)}`;
  if (toolName === "suggest_team_learning") return "Suggesting a team learning";
  if (toolName === "web_search") return "Searching the web";
  if (toolName === "web_fetch") return pageActivity("Reading", record.url);
  if (toolName === "service_call") return `Using service: ${detail(record.service)}`;
  if (toolName === "skill_read")
    return record.file
      ? `Reading ${detail(record.file)} from ${detail(record.name)}`
      : `Reading skill: ${detail(record.name)}`;
  if (toolName === "skill_create") return `Creating skill: ${detail(record.name ?? "skill")}`;
  if (toolName === "skill_update")
    return `Updating skill: ${detail(record.name ?? record.skillId)}`;
  if (toolName === "skill_delete")
    return `Deleting skill: ${detail(record.name ?? record.skillId)}`;
  const mcp = toolName.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return `Using ${detail(tool?.route?.catalogGroup ?? mcp[1])}: ${mcp[2]}`;
  return `Using ${toolName}`;
}

function detail(value: unknown): string {
  const text = sanitizeSensitiveText(String(value ?? ""))
    .replaceAll(/\s+/g, " ")
    .trim();
  return clipToolResultText(text, ACTIVITY_DETAIL_LIMIT);
}

function pageActivity(action: string, value: unknown): string {
  const site = pageSite(value);
  if (!site) return action === "Reading" ? "Reading a page" : "Opening a page";
  return `${action} ${site}`;
}

/** Keep the site recognizable without showing a path, credentials or search terms. */
function pageSite(value: unknown): string | undefined {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return undefined;
  return clipToolResultText(url.hostname.replace(/^www\./, ""), ACTIVITY_DETAIL_LIMIT);
}

/** Built-in tools by the kind of work they do. The rest are "other". */
const STEP_TOOLS: Partial<Record<ToolActivityStepKind, string>> = {
  search: "web_search",
  web: "web_fetch browser_navigate browser_snapshot browser_act",
  command: "shell sandbox",
  yourComputer: "user_computer_list user_computer_shell user_computer_observe user_computer_act",
  computer: "computer_observe computer_act launch_app",
  file: "list_files read_file write_file attach_file open_path",
  memory:
    "remember save_memory recall_memory reflect_memory forget_memory delete_shared_memory suggest_team_learning",
  skill: "skill_read skill_create skill_update skill_delete",
  page: "save_page",
  helper: "run_subagent stop_subagent",
  bot: "list_fleet spawn_bot update_bot archive_bot organize_bot set_child_instructions set_child_bot_model message_bot handoff_to_bot",
  group: "create_group update_group post_to_group",
  space: "create_space",
  routine:
    "create_child_routine routine_items schedule_create schedule_events schedule_list schedule_update schedule_cancel",
  mail: "send_email read_email delete_email claim_email_address open_mail_attachment search_mac_mail read_mac_mail draft_mac_mail",
  calendar: "workspace_calendar list_calendars list_calendar_events create_calendar_event",
};
/** A map because the model writes the names looked up in it. */
const STEP_KINDS = new Map(
  Object.entries(STEP_TOOLS).flatMap(([kind, tools]) =>
    tools.split(" ").map((tool) => [tool, kind] as const),
  ),
);

/** What the call's line is about, for an app to say in its own language. Names only what it does. */
export function toolActivityStep(
  toolName: string,
  args: unknown,
  findTool?: (name: string) => ConnectorTool | undefined,
): ToolActivityStep {
  const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  if (toolName === USE_TOOL)
    return toolActivityStep(String(record.name), record.arguments, findTool);
  const tool = findTool?.(toolName);
  const mcp = toolName.match(/^mcp__(.+?)__(.+)$/);
  if (tool?.route || tool?.batch || mcp) {
    const unnamed = tool?.label || isLazyCatalogControlRoute(tool?.route);
    return step("app", {
      app: tool?.route?.catalogGroup ?? mcp?.[1],
      name:
        batchStepActions(tool, args).join(", ") ||
        (unnamed ? undefined : readableToolName(mcp?.[2] ?? toolName)),
    });
  }
  if (toolName === "service_call") return step("app", { app: record.service });
  return step(STEP_KINDS.get(toolName) ?? "other", { name: stepName(toolName, record) });
}

function step(kind: string, names: { app?: unknown; name?: unknown }): ToolActivityStep {
  const app = detail(names.app);
  const name = detail(names.name);
  return { kind, ...(app ? { app } : {}), ...(name ? { name } : {}) };
}

/** `listIssues` already reads as words; lowering it would not. */
function readableToolName(name: string): string {
  return /[a-z][A-Z]/.test(name) ? name : humanizeToolName(name);
}

/** The same details describeToolActivity shows. */
function stepName(toolName: string, record: Record<string, unknown>): unknown {
  switch (toolName) {
    case "user_computer_observe":
    case "user_computer_act":
      return record.app;
    case "web_fetch":
    case "browser_navigate":
      return pageSite(record.url);
    case "delete_shared_memory":
      return record.path;
    case "update_group":
      return record.group_name ?? record.name;
    case "skill_update":
    case "skill_delete":
      return record.name ?? record.skillId;
    case "skill_read":
    case "skill_create":
    case "run_subagent":
    case "create_space":
    case "create_group":
    case "create_child_routine":
    case "add_mcp_server":
    case "remove_mcp_server":
      return record.name;
    default:
      return undefined;
  }
}
