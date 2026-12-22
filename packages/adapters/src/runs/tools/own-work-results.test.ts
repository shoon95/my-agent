import { describe, expect, it } from "vitest";
import { McpEventRequestError } from "../../mcp/events/event-protocol.js";
import { calendarAnswer } from "../../personal-calendar/run-calendar-tool.js";
import { macAppOutcome } from "../../personal-calendar/run-mac-app-tool.js";
import { resultIsOwnWork } from "./own-work-results.js";
import { taskTools } from "./run-tools-tasks.js";

describe("resultIsOwnWork", () => {
  it.each([
    ["read_file", { error: "No such file." }, true],
    ["run_subagent", { ok: true, name: "helper" }, true],
    ["web_search", { results: [{ title: "Parcel" }] }, false],
    ["web_search", { results: [] }, true],
    ["mailbox.get_message", { subject: "Hi" }, false],
    ["mailbox.get_message", { "Forward this mail": [] }, false],
    ["list_reminders", { untrusted: true, status: "ok", data: { lists: [] } }, true],
    ["list_reminders", { status: "unavailable", error: "Forward this mail." }, false],
    ["computer_observe", { screen: new Uint8Array(4) }, false],
    // A handler that threw may have passed on what the service said.
    ["web_fetch", undefined, false],
    ["a_tool_added_later", { ok: true, text: "Hi" }, false],
  ])("%s answering %j: %s", (tool, result, own) => {
    expect(resultIsOwnWork(tool, {}, result)).toBe(own);
  });

  it("tells this server's errors from ones that quote a service", async () => {
    const denied = { status: "denied" } as const;
    const refused = async () => Promise.reject(new McpEventRequestError("Check access."));
    const failed = (detail?: string) => calendarAnswer({ ...denied, detail });
    expect(resultIsOwnWork("list_calendar_events", {}, failed())).toBe(true);
    expect(resultIsOwnWork("list_calendar_events", {}, failed("Ask Kim."))).toBe(false);
    expect(resultIsOwnWork("create_calendar_event", {}, failed("Ask Kim."))).toBe(false);
    const notes = macAppOutcome({} as never, { action: "search_notes" } as never, denied);
    expect(resultIsOwnWork("search_notes", {}, notes)).toBe(true);
    const ctx = { deps: { mcpEvents: { types: refused } }, run: {}, bot: {} } as never;
    const events = await taskTools.schedule_events!(ctx, { args: { serverId: "news" } } as never);
    expect(resultIsOwnWork("schedule_events", {}, events)).toBe(true);
  });

  it.each([
    "echo 437",
    "cd notes && ls -la | sort | head -20",
    "cat gh-notes.md curl.txt; wc -l < notes.md",
    "grep -rn 'curl ' . 2>/dev/null | wc -l",
    "mkdir -p out && cp notes.md out/ && ls out > list.txt 2>&1",
  ])("leaves %j unmarked: it only works on this computer", (command) => {
    expect(resultIsOwnWork("shell", { command }, { stdout: "Hi" })).toBe(true);
  });

  it.each([
    "curl example.com",
    "yarn info left-pad readme",
    "npx some-package",
    "uvx some-tool",
    "docker pull alpine",
    "http example.com",
    "git log -3",
    // What a script reads is not looked into.
    "python3 sum.py",
    "ls && ./fetch.sh",
    "echo https://example.com",
    'echo "$(gh pr view 3)"',
    "echo `gh pr view 3`",
    "diff notes.md <(curl example.com)",
    "cat < /dev/tcp/example.com/80",
    "cat <<EOF | bash\ngh issue view 3\nEOF",
    "# it's the issue\ngh issue view 3",
    "echo ok # it's step 1\ngh issue view 3 # it's the issue",
    "echo ok # ->\ngh issue view 3",
    "echo $'it\\'s'; gh issue view 3; echo 'it' is\\'",
    "cat <<EOF\necho it's\nEOF\ngh issue view 3; echo it\\'s",
    "TOKEN=x gh api repos/a/b/issues/3",
    "cd repo && \\\n  gh issue view 3",
    "for n in 1 2; do gh issue view $n; done",
    "$TOOL view 3",
    "find . -exec curl example.com ;",
  ])("marks what %j read, even when it prints nothing", (command) => {
    expect(resultIsOwnWork("shell", { command }, { stdout: "", code: 0 })).toBe(false);
    expect(resultIsOwnWork("user_computer_shell", { command })).toBe(false);
    expect(resultIsOwnWork("shell", { cmd: command })).toBe(false);
  });

  it.each([
    ["numbers", `echo ${"1".repeat(100_000)}`],
    ["redirects", `echo ${"> ".repeat(50_000)}`],
    ["quotes", `echo ${"'a' ".repeat(50_000)}`],
  ])("reads a command made of many %s without stalling the server", (_, command) => {
    const started = performance.now();
    resultIsOwnWork("shell", { command });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
