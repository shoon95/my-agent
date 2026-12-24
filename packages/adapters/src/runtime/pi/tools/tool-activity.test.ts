import type { ConnectorTool } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import { USE_TOOL } from "../../../tools/builtin.tool-definition.js";
import { describeToolActivity, toolActivityStep } from "./tool-activity.js";

const found = (tool: Partial<ConnectorTool>) => (): ConnectorTool => ({
  name: "",
  description: "",
  inputSchema: {},
  ...tool,
});

describe("toolActivityStep", () => {
  it.each([
    ["web_search", { query: "빵집" }, { kind: "search" }],
    ["web_fetch", { url: "https://www.example.com/a?q=1" }, { kind: "web", name: "example.com" }],
    ["browser_navigate", { url: "javascript:x" }, { kind: "web" }],
    ["browser_act", {}, { kind: "web" }],
    ["shell", { command: "ls" }, { kind: "command" }],
    ["read_file", { path: "일기.md" }, { kind: "file" }],
    ["list_files", {}, { kind: "file" }],
    ["computer_act", {}, { kind: "computer" }],
    ["user_computer_shell", { command: "ls" }, { kind: "yourComputer" }],
    ["user_computer_act", { app: "Safari" }, { kind: "yourComputer", name: "Safari" }],
    ["remember", { text: "생일" }, { kind: "memory" }],
    ["delete_shared_memory", { path: "team.md" }, { kind: "memory", name: "team.md" }],
    ["skill_read", { name: "주간 보고" }, { kind: "skill", name: "주간 보고" }],
    ["skill_delete", { skillId: "s1" }, { kind: "skill", name: "s1" }],
    ["save_page", { title: "여행" }, { kind: "page" }],
    ["run_subagent", { name: "scout" }, { kind: "helper", name: "scout" }],
    [
      "update_group",
      { group_name: "여행 팀", name: "새 이름" },
      { kind: "group", name: "여행 팀" },
    ],
    ["create_space", { name: "회사" }, { kind: "space", name: "회사" }],
    ["create_child_routine", { name: "아침 소식" }, { kind: "routine", name: "아침 소식" }],
    // The line leaves this name out, so it is not sent either.
    ["schedule_create", { name: "아침 소식" }, { kind: "routine" }],
    ["message_bot", {}, { kind: "bot" }],
    ["send_email", { to: "a@example.com" }, { kind: "mail" }],
    ["list_calendar_events", {}, { kind: "calendar" }],
    ["service_call", { service: "Linear" }, { kind: "app", app: "Linear" }],
    ["add_mcp_server", { name: "Linear" }, { kind: "other", name: "Linear" }],
    ["show_directions", { destination: "강남역" }, { kind: "other" }],
    ["get_current_location", {}, { kind: "other" }],
    ["constructor", undefined, { kind: "other" }],
  ])("groups %s %o", (name, args, step) => {
    expect(toolActivityStep(name, args)).toEqual(step);
    expect(toolActivityStep(USE_TOOL, { name, arguments: args })).toEqual(step);
  });

  it.each([
    [
      "mcp__integration-117e__search_threads",
      { route: { connectorId: "mcp", toolName: "search_threads", catalogGroup: "Gmail (회사)" } },
      { kind: "app", app: "Gmail (회사)", name: "Search threads" },
    ],
    ["mcp__github__listIssues", undefined, { kind: "app", app: "github", name: "listIssues" }],
    [
      "GMAIL_SEND_EMAIL",
      { route: { connectorId: "composio", toolName: "GMAIL_SEND_EMAIL" } },
      { kind: "app", name: "Gmail send email" },
    ],
    // A connected app's tool can have the name of a built-in one.
    [
      "send_email",
      { route: { connectorId: "installed", toolName: "op-1", catalogGroup: "사내 메일" } },
      { kind: "app", app: "사내 메일", name: "Send email" },
    ],
    // Neither a catalog's own controls nor a label is the name of an app's tool.
    [
      "apps_search_tools",
      { route: { connectorId: "composio", toolName: "__catalog_search" } },
      { kind: "app" },
    ],
    [
      "VENDOR_SEARCH_TOOLS",
      { label: "Finding tools", route: { connectorId: "composio", toolName: "SEARCH" } },
      { kind: "app" },
    ],
  ])("names the app and tool of %s", (name, tool, step) => {
    expect(toolActivityStep(name, {}, tool && found({ name, ...tool }))).toEqual(step);
  });

  it("names the actions a batch runs", () => {
    const batch = { items: "tools", action: "tool_slug", arguments: "arguments" };
    const tools = ["POSTIZ_LIST_POSTS", "GMAIL_FETCH"].map((slug) => ({ tool_slug: slug }));
    expect(toolActivityStep("VENDOR_MULTI", { tools }, found({ batch }))).toEqual({
      kind: "app",
      name: "Postiz list posts, Gmail fetch",
    });
  });

  it("hides and cuts a name as the line does", () => {
    const args = { name: `a\n\tpassword=fake-password ${"가".repeat(200)}` };
    const { name } = toolActivityStep("create_space", args);
    expect(describeToolActivity("create_space", args)).toBe(`Creating space: ${name}`);
    expect(name).not.toContain("fake-password");
  });
});
