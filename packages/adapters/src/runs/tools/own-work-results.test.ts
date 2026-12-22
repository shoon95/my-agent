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
    "python3 sum.py notes.md",
    "cat gh-notes.md curl.txt",
    "git status && git log -3; git diff | head; git commit -m 'npm install; gh now works'",
    "grep -rn 'curl ' . | wc -l",
    "npm run build && pnpm test && pip list",
    "cat > README.md <<'EOF'\n# It's easy\nnpm install\ngit clone\nEOF\nls",
    "# it's the total\nwc -l notes.md",
    "# it's what npm install did\nwc -l notes.md",
  ])("leaves %j unmarked", (command) => {
    expect(resultIsOwnWork("shell", { command }, { stdout: "Hi" })).toBe(true);
  });

  it.each([
    "curl example.com",
    "open https://example.com",
    "cd repo && gh issue view 3 --comments",
    "GH_PAGER= gh api repos/a/b/issues/3/comments > /tmp/a.json",
    'echo "$(gh pr view 3)"',
    "bash -lc 'cd repo && gh issue view 3'",
    "bash <<EOF\ngh issue view 3\nEOF",
    "cat <<EOF | bash\ngh issue view 3\nEOF",
    "cat <<EOF\nThe end marker never comes\ngh issue view 3",
    "# it's the issue\ngh issue view 3",
    'TITLE="a b" timeout 5s curl example.com',
    "for n in 1 2; do gh issue view $n; done",
    "git clone git@example.com:a/b.git",
    "git -C repo --no-pager fetch origin",
    "timeout 30 ssh host cat notes.md",
    "npm view left-pad readme",
    "pnpm --dir app add left-pad",
    "python3 -m pip install left-pad",
    "w3m example.com",
    "GH_TOKEN=x \\\n  gh api repos/a/b/issues/3/comments",
    "timeout 30 \\\n  curl -s example.com",
    "git -C repo \\\r\n  pull\r\n",
    "cd repo && \\\n  gh issue view 3",
  ])("marks what %j read, even when it prints nothing", (command) => {
    expect(resultIsOwnWork("shell", { command }, { stdout: "", code: 0 })).toBe(false);
    expect(resultIsOwnWork("user_computer_shell", { command })).toBe(false);
    expect(resultIsOwnWork("shell", { cmd: command })).toBe(false);
  });

  it.each([
    ["numbers", `nums=(${"10 ".repeat(30)}); echo $nums`],
    ["numbers after an open quote", `# it's a list\n${"10 ".repeat(30)}`],
    ["options", `git ${"-c a=b ".repeat(40)}status`],
    ["blank lines in a heredoc", `cat <<EOF\n${"\n".repeat(50_000)}`],
    ["heredocs", "cat <<EOF\n".repeat(10_000)],
    ["substitutions", "$(".repeat(50_000)],
    ["shells", "sh ".repeat(20_000)],
  ])("reads a command made of many %s without stalling the server", (_, command) => {
    const started = performance.now();
    expect(resultIsOwnWork("shell", { command })).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
