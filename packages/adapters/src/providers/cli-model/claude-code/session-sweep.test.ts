import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { PrismaClient } from "@rakazo/db";
import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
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

/** A session file last written this long ago. */
function leaveFile(place: string, name: string, ago: number) {
  mkdirSync(place, { recursive: true });
  const written = new Date(Date.now() - ago);
  writeFileSync(join(place, name), "{}");
  for (const path of [join(place, name), place]) utimesSync(path, written, written);
}

it("removes what an earlier process left, but not what another one may be using", async () => {
  await turn("kept");
  const kept = sessionsLeft();
  leaveFile(join(rakazoFolder(), "left"), "tool-results.txt", 71 * MINUTE);
  leaveFile(rakazoFolder(), "left.jsonl", 71 * MINUTE);
  leaveFile(rakazoFolder(), "in-use.jsonl", 69 * MINUTE);
  await sweep();
  await expectLeft([...kept, "in-use.jsonl"]);
});

it("tries again to remove a cleared chat's files when it could not", async () => {
  await turn("cleared");
  generations.set("cleared", 1);
  const log = createTestSink();
  installLogger(createLogger({ service: "test", sinks: [log] }));
  chmodSync(rakazoFolder(), 0o500);
  try {
    await sweep();
    // The removal goes on after the sweep, so it has failed only once this is in the log.
    await vi.waitFor(() => expect(log.events).toHaveLength(1));
  } finally {
    chmodSync(rakazoFolder(), 0o700);
  }
  expect(sessionsLeft()).toHaveLength(1);
  await sweep();
  await expectLeft([]);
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
  const place = dirname(dirname(join(folder, saved()[0]!)));
  leaveFile(join(place, "-an-earlier-folder"), "left.jsonl", 71 * MINUTE);
  expect(saved()).toHaveLength(2);
  // It passes over a file and a link beside the folders, and goes on after one it cannot read.
  leaveFile(place, ".DS_Store", 71 * MINUTE);
  symlinkSync(own, join(place, "elsewhere"));
  const unreadable = join(place, "+unreadable");
  mkdirSync(unreadable, { mode: 0o000 });
  const log = createTestSink();
  installLogger(createLogger({ service: "test", sinks: [log] }));
  generations.set("cleared", 1);
  await sweep();
  chmodSync(unreadable, 0o700);
  expect(log.events).toHaveLength(1);
  // What is left is seen through the link.
  await vi.waitFor(() => expect(saved().map((file) => basename(file))).toEqual(["mine.jsonl"]));
  expect(readdirSync(own)).toEqual(["mine.jsonl"]);
});

it("does nothing on a server whose model is not the CLI's", () => {
  const prisma = {} as PrismaClient;
  const other = { deploymentModelConfigured: true, defaultProvider: "anthropic" };
  expect(cliSessionSweeper(other, prisma)).toBeUndefined();
  const unset = { deploymentModelConfigured: false, defaultProvider: CLAUDE_CODE_PROVIDER_ID };
  expect(cliSessionSweeper(unset, prisma)).toBeUndefined();
});
