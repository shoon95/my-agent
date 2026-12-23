import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryRealtimeFanout } from "@rakazo/adapters";
import { expect, it, vi } from "vitest";
import { createApp } from "../app.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;

// In production the worker runs apart, and cannot know whose chat the API's session files hold.
it.skipIf(!databaseUrl).each(["graphile", "memory"])(
  "an API with %s jobs removes the CLI sessions no chat continues",
  async (wakeupDriver) => {
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "rakazo-cli-session-cleanup-")));
    vi.stubEnv("TMPDIR", dataDir);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(dataDir, "config"));
    // The CLI names a project's folder after the one it works in.
    const cwd = join(dataDir, `rakazo-claude-code-${process.getuid?.() ?? "user"}`);
    const folder = join(dataDir, "config", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(folder, { recursive: true });
    for (const name of ["left.jsonl", "in-use.jsonl"]) writeFileSync(join(folder, name), "{}");
    const before = new Date(performance.timeOrigin - 71 * 60_000);
    utimesSync(join(folder, "left.jsonl"), before, before);
    const api = await createApp({
      databaseUrl: databaseUrl!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver,
      deploymentModelConfigured: true,
      defaultProvider: "claude-code",
      realtime: new InMemoryRealtimeFanout(),
    });
    try {
      await vi.waitFor(() => expect(readdirSync(folder)).toEqual(["in-use.jsonl"]));
    } finally {
      await api.stop();
      vi.unstubAllEnvs();
      rmSync(dataDir, { recursive: true, force: true });
    }
  },
);
