import { createHash } from "node:crypto";
import { parseConnectionToolRuleValue } from "@rakazo/contracts";
import { isAppToolRule } from "@rakazo/core";
import type { PrismaClient } from "../database/client.js";
import { connectionIn, mcpServerIn } from "../spaces/organization-items.js";

/** A tool of one of an app's accounts, by a name that stays its own whatever the others do. */
export function accountToolName(tool: string, connectionId: string): string {
  const suffix = createHash("sha256")
    .update(JSON.stringify([connectionId, tool]))
    .digest("hex")
    .slice(0, 16);
  // Keep the full action name for approval classification. Long names put the
  // account hash first so runtime name truncation cannot erase the account.
  return tool.length <= 46 ? `${tool}__${suffix}` : `account_${suffix}__${tool}`;
}

const ACCOUNT_HASH = /^account_[0-9a-f]{16}__|__[0-9a-f]{16}$/i;

/** The gate ignores a rule's case, but the hash was made from the action's own. */
function isAccountTool(name: string, tool: string, connectionId: string): boolean {
  return [tool, tool.toUpperCase(), tool.toLowerCase()].some(
    (spelling) => accountToolName(spelling, connectionId).toLowerCase() === name,
  );
}

/**
 * Leaves out what was always allowed on a connection that is gone. A rule holds a tool's name,
 * which the next account can have too, so an allowance from before the connection it would now
 * reach was given to an earlier one. Rules that ask or block stay, as they only make it safer.
 */
export async function withoutEarlierConnections<
  Rule extends { effect: string; matchKind: string; matchValue: string; createdAt: Date },
>(
  prisma: Pick<PrismaClient, "mcpServer" | "connection">,
  scope: { spaceId: string; userId: string },
  rules: Rule[],
): Promise<Rule[]> {
  const allowances = rules.filter(
    ({ effect, matchKind }) =>
      effect === "always_allow" && (matchKind === "tool" || matchKind === "connection_tool"),
  );
  if (!allowances.length) return rules;
  const [servers, accounts] = await Promise.all([
    prisma.mcpServer.findMany({
      where: mcpServerIn(scope),
      select: { id: true, slug: true, createdAt: true },
    }),
    prisma.connection.findMany({
      where: { ...connectionIn(scope), status: { not: "revoked" } },
      select: {
        id: true,
        organizationId: true,
        connectorId: true,
        provider: true,
        status: true,
        createdAt: true,
      },
    }),
  ]);
  const connectors = [...new Set(accounts.map(({ connectorId }) => connectorId))];
  const earlier = ({ matchKind, matchValue, createdAt }: Rule) => {
    // One action of a server that runs many names the server itself.
    if (matchKind === "connection_tool") {
      const id = parseConnectionToolRuleValue(matchValue)?.connectionId;
      return servers.some((server) => server.id === id && server.createdAt >= createdAt);
    }
    const name = matchValue.toLowerCase();
    if (name.startsWith("mcp__"))
      return servers.some(
        (server) =>
          name.startsWith(`mcp__${server.slug.toLowerCase()}__`) && server.createdAt >= createdAt,
      );
    const tool = matchValue.replace(ACCOUNT_HASH, "");
    // A plain name does not tell which connector runs it, so an account left on one cannot stand
    // for a newer account of the same app on another. A login that has not finished counts once it
    // began after the allowance: it may already run there, and finishing it does not renew its date.
    const reaches = connectors.map((connectorId) => {
      const own = accounts.filter((account) => account.connectorId === connectorId);
      // A member's only account of an app has the plain name, which starts with the app's. The
      // longest such app owns it (GITHUB_MCP, not GITHUB). An organization's account never has it.
      const named = own.filter(
        ({ organizationId, provider }) =>
          !organizationId && name.startsWith(`${provider.toLowerCase()}_`),
      );
      const longest = Math.max(...named.map(({ provider }) => provider.length));
      const reached = own.filter((account) =>
        tool === matchValue
          ? (named.includes(account) && account.provider.length === longest) ||
            isAppToolRule(matchValue, connectorId, account.provider)
          : isAccountTool(name, tool, account.id),
      );
      const since = reached.filter((account) => account.createdAt >= createdAt);
      const given = reached.some(
        (account) => account.status === "connected" && !since.includes(account),
      );
      if (given) return "given";
      if (since.length) return "newer";
      return reached.length ? "signed out" : "none";
    });
    return (
      reaches.includes("newer") || (reaches.includes("signed out") && !reaches.includes("given"))
    );
  };
  return rules.filter((rule) => !(allowances.includes(rule) && earlier(rule)));
}
