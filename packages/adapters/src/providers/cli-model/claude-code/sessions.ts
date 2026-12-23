import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync } from "node:fs";
import { readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bestEffort } from "@rakazo/logging";
import { privateFolder } from "../../../cli-models/cli-process.js";
import type { TurnChat } from "../../../runtime/pi/pi-runtime-scope.js";
import { claudeCodeEnv, claudeCodeSetupToken } from "./cli.js";

/**
 * The CLI adds its own reminders (the date, its token budget) to the newest message of each
 * request and keeps them only in its saved session. Replaying Rakazo's transcript drops them, so
 * every step's prompt would differ from the step before and nothing past the system prompt would
 * be read from the prompt cache. Each step therefore continues the CLI's own session from where
 * the previous step left it, and sends only the reply and what came after it. The session is
 * continued from just before the reply: after a tool call the CLI saves its own refusal to run
 * it (one per call, between the calls), and none of that may stay in the conversation.
 *
 * A session lives on this machine and in this process's memory: a step that finds none here (a
 * restart, another process, an edited transcript) replays the whole transcript as a new session.
 */
export interface SavedSession {
  id: string;
  chat: TurnChat;
  /** The CLI's id for its last entry before the reply; the reply and the rest are sent again. */
  resumeAt: string;
  /** The CLI's config dir and working folder, which decide where its session files live. */
  configDir: string;
  cwd: string;
  savedAt: number;
}

/** Kept a little past the prompt cache's longest lifetime, after which a resume saves nothing. */
const SESSION_IDLE_MS = 70 * 60_000;
const MAX_SESSIONS = 100;

/** Keyed by a hash of the transcript each session holds. */
const sessions = new Map<string, SavedSession>();

/** A running hash of the frames a session holds, starting from what the prompt is built from. */
export function transcriptHashes(seed: unknown, messages: unknown[]): string[] {
  let hash = createHash("sha256").update(JSON.stringify(seed)).digest("hex");
  return messages.map((message) => {
    hash = createHash("sha256").update(hash).update(JSON.stringify(message)).digest("hex");
    return hash;
  });
}

/**
 * The session whose reply is latest in this transcript, removed so only one step uses it. `held`
 * is the number of frames before that reply, which the session already holds.
 */
export function takeSession(
  hashes: string[],
  isReply: (index: number) => boolean,
): { session: SavedSession; held: number; key: string } | undefined {
  // The last frame is the one to answer, so a session's reply comes before it.
  for (let index = hashes.length - 2; index >= 0; index -= 1) {
    if (!isReply(index)) continue;
    const key = hashes[index]!;
    const session = sessions.get(key);
    if (!session) continue;
    sessions.delete(key);
    if (Date.now() - session.savedAt > SESSION_IDLE_MS) {
      forgetSessionFiles(session);
      continue;
    }
    return { session, held: index, key };
  }
  return undefined;
}

export function saveSession(hash: string, session: SavedSession): void {
  const replaced = sessions.get(hash);
  if (replaced && replaced.id !== session.id) forgetSessionFiles(replaced);
  sessions.delete(hash);
  sessions.set(hash, session);
  const now = Date.now();
  for (const [key, entry] of sessions) {
    if (sessions.size <= MAX_SESSIONS && now - entry.savedAt <= SESSION_IDLE_MS) break;
    sessions.delete(key);
    forgetSessionFiles(entry);
  }
}

/** Undefined when the file or folder does not exist, or another cleanup removed it first. */
function unlessMissing<T>(reading: Promise<T>): Promise<T | undefined> {
  return reading.catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
}

/** The CLI keeps a session's transcript in `<config dir>/projects/<folder named for its cwd>/`. */
const projectFolders = new Map<string, string>();

async function findProjectFolder(session: { id: string; configDir: string }) {
  const projects = join(session.configDir, "projects");
  const entries = await unlessMissing(readdir(projects, { withFileTypes: true }));
  for (const entry of entries ?? []) {
    if (!entry.isDirectory()) continue;
    const folder = join(projects, entry.name);
    const found = await stat(join(folder, `${session.id}.jsonl`)).then(
      () => true,
      () => false,
    );
    if (found) return folder;
  }
  return undefined;
}

type SessionPlace = Pick<SavedSession, "id" | "configDir" | "cwd">;

async function sessionFolder(session: SessionPlace): Promise<string | undefined> {
  const key = JSON.stringify([session.configDir, session.cwd]);
  const found = projectFolders.get(key) ?? (await findProjectFolder(session));
  if (found) projectFolders.set(key, found);
  return found;
}

/** The CLI's id for the entry its session saved just before this one, if the session has both. */
export async function entryBefore(session: SessionPlace, entry: string) {
  const folder = await sessionFolder(session);
  if (!folder) return undefined;
  const lines = (await readFile(join(folder, `${session.id}.jsonl`), "utf8")).split("\n");
  for (const line of lines) {
    if (!line.includes(entry)) continue;
    const saved = JSON.parse(line) as { uuid?: unknown; parentUuid?: unknown };
    if (saved.uuid === entry)
      return typeof saved.parentUuid === "string" ? saved.parentUuid : undefined;
  }
  return undefined;
}

/** Sessions whose files are not removed yet. The sweep tries those that failed again. */
const forgotten = new Set<SessionPlace>();

/** Removes a session Rakazo no longer continues, so the CLI's sessions do not pile up. */
export function forgetSessionFiles(session: SessionPlace): void {
  forgotten.add(session);
  void bestEffort(
    "Remove a finished Claude Code session",
    (async () => {
      const folder = await sessionFolder(session);
      if (folder) {
        await rm(join(folder, `${session.id}.jsonl`), { force: true });
        await rm(join(folder, session.id), { recursive: true, force: true });
      }
      forgotten.delete(session);
    })(),
  );
}

/** The CLI names its working folder in the first message, so every turn uses the same empty one. */
export const workingFolder = privateFolder("rakazo-claude-code", true);

const tokenSessionsFolder = privateFolder("rakazo-claude-code-sessions", false);

/**
 * With the setup token the CLI gets a new, empty config dir for each turn, so nothing it stores
 * (such as the account's profile) reaches a later turn. Only its `projects` folder, where it saves
 * sessions, is linked to one that lasts. Returns the new config dir and that lasting folder's
 * parent, which is where Rakazo finds the sessions.
 */
export function tokenConfigFolder(parent: string): { configDir: string; sessionsDir: string } {
  const sessionsDir = tokenSessionsFolder();
  const projects = join(sessionsDir, "projects");
  mkdirSync(projects, { recursive: true, mode: 0o700 });
  const configDir = unsavedConfigFolder(parent);
  symlinkSync(projects, join(configDir, "projects"), "junction");
  return { configDir, sessionsDir };
}

/** 대화를 남기지 않는 요청의 설정 폴더. 요청 폴더 안에만 있어 `projects`까지 함께 지워진다. */
export function unsavedConfigFolder(parent: string): string {
  const configDir = join(parent, "config");
  mkdirSync(configDir, { mode: 0o700 });
  return configDir;
}

/** Where the CLI keeps its sign-in and sessions unless CLAUDE_CONFIG_DIR says otherwise. */
const CLI_HOME_FOLDER = ".claude";

/**
 * The config dir the CLI started with this environment and working folder uses. Only its
 * sessions are touched.
 */
export function cliConfigDir(childEnv: Record<string, string>, cwd: string): string {
  const home = childEnv.HOME ?? childEnv.USERPROFILE ?? "";
  return resolve(cwd, childEnv.CLAUDE_CONFIG_DIR ?? join(home, CLI_HOME_FOLDER));
}

/**
 * The project folders that hold only Rakazo's sessions. In the operator's own config dir that is
 * the one the CLI names for Rakazo's working folder; their other projects are never looked into,
 * and neither is a folder a link leads to.
 */
async function rakazoProjectFolders(): Promise<string[]> {
  const cwd = workingFolder();
  const own = claudeCodeSetupToken()
    ? undefined
    : (await realpath(cwd)).replace(/[^a-zA-Z0-9]/g, "-");
  const configDir = own ? cliConfigDir(claudeCodeEnv(), cwd) : tokenSessionsFolder();
  const projects = join(configDir, "projects");
  const entries = (await unlessMissing(readdir(projects, { withFileTypes: true }))) ?? [];
  return entries
    .filter((entry) => entry.isDirectory() && (!own || entry.name === own))
    .map((entry) => join(projects, entry.name));
}

/** A file does not say which chat or process it is of, so only its age decides. */
async function removeOldFiles(folder: string, now: number): Promise<void> {
  for (const file of (await unlessMissing(readdir(folder))) ?? []) {
    const path = join(folder, file);
    const written = (await unlessMissing(stat(path)))?.mtimeMs;
    if (written !== undefined && now - written > SESSION_IDLE_MS)
      await rm(path, { recursive: true, force: true });
  }
}

/**
 * Removes the sessions no step will continue: those of a chat that was deleted or had messages
 * removed since, and those kept too long, whoever left them. `generationsOf` reads the
 * current generation of the chats that still exist.
 */
export async function sweepSessions(
  generationsOf: (threadIds: string[]) => Promise<Map<string, number>>,
): Promise<void> {
  const now = Date.now();
  for (const session of forgotten) forgetSessionFiles(session);
  const folders = await bestEffort("Find Claude Code sessions", rakazoProjectFolders());
  for (const folder of folders ?? [])
    await bestEffort("Remove old Claude Code sessions", removeOldFiles(folder, now));
  const held = [...sessions];
  if (!held.length) return;
  const generations = await generationsOf([...new Set(held.map(([, { chat }]) => chat.threadId))]);
  for (const [key, session] of held) {
    const { threadId, generation } = session.chat;
    const current = generations.get(threadId) === generation;
    if (current && now - session.savedAt <= SESSION_IDLE_MS) continue;
    // A step may have taken it while the chats were read; it is looked at again once put back.
    if (sessions.get(key) !== session) continue;
    sessions.delete(key);
    forgetSessionFiles(session);
  }
}
