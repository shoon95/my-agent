import { createHash } from "node:crypto";
import type { AdapterContext, ComputerRef, SandboxProvider } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { isAloneInSpace } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import type { VaultItemUse } from "../secrets/vault/vault-access.js";
import { teamBrowserProfileName } from "./computer-workspace.js";
import { sandboxKindCapabilities } from "./sandbox/sandbox-kind-capabilities.js";
import { SHARED_SIGN_INS_SCRIPT } from "./shared-sign-ins.script.js";

const SYNC_TIMEOUT_MS = 20_000;
/** The script's exit code when this bot's browser is not running. */
const NO_BROWSER = 3;
const NO_PYTHON = 127;

/** Tools that open or read the bot's own browser, so its sign-ins must be in place first. */
export const SIGNED_IN_BROWSER_TOOLS: ReadonlySet<string> = new Set([
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  "computer_observe",
  "computer_act",
  "open_path",
  "launch_app",
]);

/**
 * The file this bot shares website sign-ins through and the sites left out, or null when it shares none. Only bots one
 * person alone can reach share: same owner, same Team Computer, nobody else in the Space, and no
 * outside chat such as a Slack channel, where other people would act with the owner's accounts.
 */
async function sharedSignInsScope(prisma: PrismaClient, computerId: string, botId: string) {
  const bot = await prisma.bot.findFirst({
    where: {
      id: botId,
      computerId,
      archivedAt: null,
      conversationMode: "shared",
      computer: { scope: "team" },
      externalConversations: { none: {} },
      messagingInstallations: { none: {} },
    },
    select: { userId: true, spaceId: true },
  });
  if (!bot || !(await isAloneInSpace(prisma, bot))) return null;
  const owner = createHash("sha256").update(bot.userId).digest("hex").slice(0, 32);
  // Logins the owner limits now, wherever and whenever a browser was signed in with them.
  const limited = await prisma.vaultCredential.findMany({
    where: {
      userId: bot.userId,
      auth: { path: ["type"], equals: "login" },
      OR: [{ policy: { not: "allow" } }, { limits: { some: { spaceId: bot.spaceId } } }],
    },
    select: {
      origin: true,
      alsoOn: true,
      policy: true,
      limits: { where: { spaceId: bot.spaceId }, select: { spaceId: true } },
      bots: { where: { botId }, select: { botId: true } },
    },
  });
  const hosts = (logins: typeof limited) =>
    hostsOf(logins.flatMap(({ origin, alsoOn }) => [origin, ...alsoOn]));
  return {
    file: `shared-sign-ins-${owner}`,
    restricted: hosts(limited),
    // Blocked, or kept for other bots only: what this one was given before is taken back.
    barred: hosts(
      limited.filter(
        ({ policy, limits, bots }) => policy === "off" || (limits.length && !bots.length),
      ),
    ),
  };
}

const hostsOf = (origins: readonly string[]) =>
  origins.filter((origin) => URL.canParse(origin)).map((origin) => new URL(origin).hostname);

type SignInSync = {
  computer: ComputerRef;
  computerId: string;
  botId: string;
  /** Origins whose sign-in stays with this bot. */
  keepHere?: readonly string[];
  /** Start the bot's browser if it is not running yet. */
  startBrowser?: boolean;
};

/**
 * Bring this bot's browser and the sign-ins its owner's other bots share up to date with each other.
 * Bank and payment sites are never shared. A failure is logged and leaves the browser as it was;
 * the result says whether `keepHere` is recorded, or needs no record because this bot shares nothing.
 */
export async function syncSharedSignIns(
  deps: { prisma: PrismaClient; sandbox: SandboxProvider },
  sync: SignInSync,
  given: AdapterContext,
): Promise<boolean> {
  const { kind } = sync.computer;
  const { runsOnUserMachine, unavailable } = sandboxKindCapabilities(kind);
  const profile = teamBrowserProfileName(sync.botId);
  if (kind === "fake" || runsOnUserMachine || unavailable || !profile) return true;
  const done = await bestEffort(
    "share website sign-ins between bots",
    (async () => {
      const scope = await sharedSignInsScope(deps.prisma, sync.computerId, sync.botId);
      if (!scope) return true;
      // It also runs as a run ends, when the run's own signal may already be aborted.
      const signal = AbortSignal.timeout(SYNC_TIMEOUT_MS * 2);
      const context = { ...given, botId: sync.botId, signal };
      const config = JSON.stringify({
        profile,
        ...scope,
        private: hostsOf(sync.keepHere ?? []),
      });
      const attempt = () => runCommand(deps.sandbox, sync.computer, scriptArgv(config), context);
      let result = await attempt();
      if (result.code === NO_BROWSER && sync.startBrowser) {
        await deps.sandbox.observe(sync.computer, context);
        result = await attempt();
      }
      if (result.code !== 0 && result.code !== NO_BROWSER)
        throw new Error(result.stderr.trim().split("\n").at(-1) || "sign-in sharing failed");
      if (result.code === 0)
        getLogger().info("computer.sign_ins_shared", JSON.parse(result.stdout));
      return result.code === 0;
    })(),
  );
  return done ?? false;
}

/**
 * Empty the shared sign-ins on a Team Computer once someone else is in the Space: their bots can
 * read its files. Run before a run's first use of the computer, which waits until it is done.
 */
export async function forgetSignInsOnceShared(
  deps: { prisma: PrismaClient; sandbox: SandboxProvider },
  computer: ComputerRef,
  owner: { spaceId: string; userId: string },
  context: AdapterContext,
): Promise<void> {
  const { runsOnUserMachine, unavailable } = sandboxKindCapabilities(computer.kind);
  if (computer.kind === "fake" || runsOnUserMachine || unavailable) return;
  if (await isAloneInSpace(deps.prisma, owner)) return;
  const forget = (argv: string[]) => runCommand(deps.sandbox, computer, argv, context);
  let { code } = await forget(scriptArgv(JSON.stringify({ forget: true })));
  // A restored computer may lack Python, and then never shares again: the whole file can go.
  if (code === NO_PYTHON)
    ({ code } = await forget(["sh", "-c", "rm -f .browser-profiles/shared-sign-ins-*"]));
  if (code !== 0)
    throw new Error("The computer could not be made ready for a shared space. Try again.");
}

const scriptArgv = (config: string) => ["python3", "-I", "-c", SHARED_SIGN_INS_SCRIPT, config];

async function runCommand(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  argv: string[],
  context: AdapterContext,
) {
  const result = { code: 1, stdout: "", stderr: "" };
  for await (const event of sandbox.execute(
    computer,
    {
      argv,
      cwd: ".",
      timeoutMs: SYNC_TIMEOUT_MS,
    },
    context,
  )) {
    if (event.type === "exit") result.code = event.code;
    else result[event.type] += event.data;
  }
  return result;
}

/**
 * Before a login is typed: record a login that is for this bot alone, so its sign-in never reaches
 * the other bots. Returns why nothing may be typed when that failed.
 */
export async function keepLoginWithBot(
  deps: { prisma: PrismaClient; sandbox: SandboxProvider },
  login: { spaceId: string; used: Pick<VaultItemUse, "id"> | undefined; sites: readonly string[] },
  sync: () => Promise<Omit<SignInSync, "keepHere" | "startBrowser">>,
  context: AdapterContext,
): Promise<{ error: string } | undefined> {
  if (!(await loginStaysWithBot(deps.prisma, login.spaceId, login.used))) return;
  if (await syncSharedSignIns(deps, { ...(await sync()), keepHere: login.sites }, context)) return;
  return { error: "This login could not be kept to this bot, so nothing was typed. Try again." };
}

/**
 * Whether a login the bot is about to type is for this bot alone: one the owner chose not to save,
 * asks about every time, or limited to chosen bots.
 */
export async function loginStaysWithBot(
  prisma: PrismaClient,
  spaceId: string,
  used: Pick<VaultItemUse, "id"> | undefined,
): Promise<boolean> {
  if (!used) return true;
  const open = await prisma.vaultCredential.count({
    where: { id: used.id, policy: "allow", limits: { none: { spaceId } } },
  });
  return open === 0;
}
