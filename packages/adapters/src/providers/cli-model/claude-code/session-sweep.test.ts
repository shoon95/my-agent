import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { PrismaClient } from "@rakazo/db";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cliSessionSweeper } from "../../../cli-models/runtime.js";
import { inChatTurn } from "./chat-turn.test-support.js";
import { CLAUDE_CODE_PROVIDER_ID, registerClaudeCodeProvider } from "./provider.js";
import { workingFolder } from "./sessions.js";

const FAKE_CLI = fileURLToPath(new URL("./fake-cli.test-support.mjs", import.meta.url));
const MINUTE = 60_000;
const models = registerClaudeCodeProvider(builtinModels(), {
  modelId: "claude-sonnet-5",
  accessCheck: async () => undefined,
});
const model = models.getModel(CLAUDE_CODE_PROVIDER_ID, "claude-sonnet-5")!;

let folder: string;
let projects: string;
/** What the database says of each chat. A deleted one is not there. */
let generations: Map<string, number>;
let sweep: () => Promise<void>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "rakazo-session-sweep-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(folder, "config"));
  projects = join(folder, "config", "projects");
  // The CLI's scenario: it answers every request with the same tool call.
  writeFileSync(
    join(folder, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLI}" tool "${join(folder, "record.json")}" "$@"\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${folder}${delimiter}${process.env.PATH ?? ""}`);
  generations = new Map();
  const findMany = async ({ where }: { where: { id: { in: string[] } } }) =>
    where.id.in.flatMap((id) => {
      const historyCompactionGeneration = generations.get(id);
      return historyCompactionGeneration === undefined ? [] : [{ id, historyCompactionGeneration }];
    });
  sweep = cliSessionSweeper(
    { deploymentModelConfigured: true, defaultProvider: CLAUDE_CODE_PROVIDER_ID },
    { thread: { findMany } } as unknown as PrismaClient,
  )!;
});
afterEach(async () => {
  // Drops what this test's chats left in memory, so the next one starts with none.
  generations.clear();
  await sweep();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const asked = (text: string): Context => ({
  systemPrompt: "You are a helpful bot.",
  messages: [{ role: "user", content: text, timestamp: 1 }],
  tools: [],
});
async function ask(context: Context): Promise<AssistantMessage> {
  const stream = models.streamSimple(model, context);
  for await (const _event of stream);
  return stream.result();
}
/** One turn of a chat, whose own words its session holds. */
async function turn(threadId: string, threadGeneration = 0) {
  generations.set(threadId, threadGeneration);
  await inChatTurn(models, () => ask(asked(threadId)), { threadId, threadGeneration });
}

const rakazoFolder = () => {
  const [name] = readdirSync(projects).filter((entry) => entry.includes(basename(workingFolder())));
  return join(projects, name!);
};
const sessionsLeft = () => readdirSync(rakazoFolder());
/** The removal goes on after the sweep answers. */
const expectLeft = (files: string[]) =>
  vi.waitFor(() => expect(sessionsLeft().sort()).toEqual([...files].sort()), { timeout: 5_000 });

it("removes a cleared or deleted chat's session within a pass, and keeps the others", async () => {
  await turn("kept");
  const kept = sessionsLeft();
  await turn("cleared");
  await turn("deleted");
  expect(sessionsLeft()).toHaveLength(3);
  await sweep();
  expect(sessionsLeft()).toHaveLength(3);

  generations.set("cleared", 1);
  generations.delete("deleted");
  await sweep();
  await expectLeft(kept);
});

it("leaves nothing of a side call, which no later step continues", async () => {
  await turn("kept");
  const kept = sessionsLeft();
  await inChatTurn(models, () => ask(asked("Summarize this chat")), { threadId: "kept" });
  await expectLeft(kept);
});

it("removes a session no one continued for a while, without waiting for another turn", async () => {
  await turn("quiet");
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: now + 69 * MINUTE });
  await sweep();
  expect(sessionsLeft()).toHaveLength(1);
  vi.setSystemTime(now + 71 * MINUTE);
  await sweep();
  await expectLeft([]);
});

/** A session file last written this long before this process started. */
function leaveFile(place: string, name: string, before: number) {
  mkdirSync(place, { recursive: true });
  const file = join(place, name);
  writeFileSync(file, "{}");
  const written = new Date(performance.timeOrigin - before);
  utimesSync(file, written, written);
}

it("removes what an earlier process left, but not what another one may be using", async () => {
  await turn("kept");
  const kept = sessionsLeft();
  leaveFile(rakazoFolder(), "left.jsonl", 6 * MINUTE);
  leaveFile(join(rakazoFolder(), "left"), "tool-results.txt", 6 * MINUTE);
  const written = new Date(performance.timeOrigin - 6 * MINUTE);
  utimesSync(join(rakazoFolder(), "left"), written, written);
  leaveFile(rakazoFolder(), "in-use.jsonl", MINUTE);
  // This process may have run other tests for a while, so the clock is set to just after its start.
  vi.useFakeTimers({ toFake: ["Date"], now: performance.timeOrigin + MINUTE });
  await sweep();
  await expectLeft([...kept, "in-use.jsonl"]);
});

it("never looks into the operator's own projects", async () => {
  await turn("kept");
  const own = join(projects, `${basename(rakazoFolder())}-notes`);
  leaveFile(own, "mine.jsonl", 30 * 24 * 60 * MINUTE);
  leaveFile(join(projects, "-Users-me-code"), "mine.jsonl", 30 * 24 * 60 * MINUTE);
  await sweep();
  expect(readdirSync(own)).toEqual(["mine.jsonl"]);
  expect(readdirSync(join(projects, "-Users-me-code"))).toEqual(["mine.jsonl"]);
});

it("sweeps only the folder the setup token's sessions are kept apart in", async () => {
  const own = join(projects, workingFolder().replace(/[^a-zA-Z0-9]/g, "-"));
  leaveFile(own, "mine.jsonl", 30 * 24 * 60 * MINUTE);
  vi.stubEnv("TMPDIR", folder);
  vi.stubEnv("RAKAZO_CLAUDE_CODE_SETUP_TOKEN", "1");
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fake-setup-token");
  await turn("cleared");
  const saved = () =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".jsonl") && file.startsWith("rakazo-claude-code-sessions-"),
    );
  expect(saved()).toHaveLength(1);
  // An earlier process may have worked in a folder of another name.
  const place = dirname(join(folder, saved()[0]!));
  leaveFile(join(dirname(place), "-an-earlier-folder"), "left.jsonl", 6 * MINUTE);
  expect(saved()).toHaveLength(2);
  generations.set("cleared", 1);
  await sweep();
  await vi.waitFor(() => expect(saved()).toEqual([]));
  expect(readdirSync(own)).toEqual(["mine.jsonl"]);
});

it("does nothing on a server whose model is not the CLI's", () => {
  const prisma = {} as PrismaClient;
  const other = { deploymentModelConfigured: true, defaultProvider: "anthropic" };
  expect(cliSessionSweeper(other, prisma)).toBeUndefined();
  const unset = { deploymentModelConfigured: false, defaultProvider: CLAUDE_CODE_PROVIDER_ID };
  expect(cliSessionSweeper(unset, prisma)).toBeUndefined();
});
