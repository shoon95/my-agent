import { expect, it } from "vitest";
import { resultsInstruction } from "./results.prompt.js";

const own = { nonOwnerChatRun: false, conversationThread: { externalConversationId: null } };

it("asks for a next step in chats and routines alike, and only where the user reads it", () => {
  for (const trigger of ["user", "routine", "follow_up", "webhook"])
    expect(resultsInstruction(trigger, own), trigger).toContain(
      "end with it as one short question",
    );
  for (const trigger of ["reaction", "created", "bot_message", "helper", "tickets"])
    expect(resultsInstruction(trigger, own), trigger).toBeUndefined();
  expect(resultsInstruction("user", { ...own, nonOwnerChatRun: true })).toBeUndefined();
});

it("offers a new app, MCP server or skill only with the tools to add it", () => {
  const all = resultsInstruction("user", own);
  expect(all).toContain("connect_app");
  expect(all).toContain("skill_create");
  const noApps = resultsInstruction("user", own, new Set(["connect_app"]));
  expect(noApps).not.toContain("connect_app");
  expect(noApps).toContain("skill_create");
  expect(resultsInstruction("user", own, new Set(["connect_app", "skill_create"]))).not.toContain(
    "something you lack",
  );
});
