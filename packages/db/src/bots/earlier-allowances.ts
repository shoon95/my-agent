import { createHash } from "node:crypto";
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

const ACCOUNT_HASH = /^account_[0-9a-f]{16}__|__[0-9a-f]{16}$/;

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
    (rule) => rule.effect === "always_allow" && rule.matchKind === "tool",
  );
  if (!allowances.length) return rules;
  const [servers, accounts] = await Promise.all([
    prisma.mcpServer.findMany({
      where: mcpServerIn(scope),
      select: { slug: true, createdAt: true },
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
  const earlier = ({ matchValue, createdAt }: Rule) => {
    const name = matchValue.toLowerCase();
    if (name.startsWith("mcp__"))
      return servers.some(
        (server) =>
          name.startsWith(`mcp__${server.slug.toLowerCase()}__`) && server.createdAt >= createdAt,
      );
    const tool = matchValue.replace(ACCOUNT_HASH, "");
    // A member's only account of an app has the plain name. An organization's never does.
    const reached = accounts.filter(({ id, organizationId, connectorId, provider }) =>
      tool === matchValue
        ? (!organizationId && name.startsWith(`${provider.toLowerCase()}_`)) ||
          isAppToolRule(matchValue, connectorId, provider)
        : accountToolName(tool, id) === matchValue,
    );
    const given = reached.some(
      (account) => account.status === "connected" && account.createdAt < createdAt,
    );
    return reached.length > 0 && !given;
  };
  return rules.filter((rule) => !(allowances.includes(rule) && earlier(rule)));
}
