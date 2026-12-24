import { mcpCatalogGroups, mcpToolName } from "@rakazo/adapters";
import type { ActionApprovalRule, Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { mcpServerIn } from "@rakazo/db";

type StoredRule = Omit<ActionApprovalRule, "effect" | "matchKind" | "createdAt" | "server"> & {
  effect: string;
  matchKind: string;
  createdAt: Date;
};

/**
 * Saved rules as apps list them. A rule for a connected server's tool holds the server's slug,
 * which can be an id nobody knows, so it also gets the name that the approval card showed.
 */
export async function listedApprovalRules(
  prisma: Pick<PrismaClient, "mcpServer">,
  actor: Actor,
  rows: StoredRule[],
): Promise<ActionApprovalRule[]> {
  const ofServer = ({ matchKind, matchValue }: StoredRule) =>
    matchKind === "tool" && matchValue.toLowerCase().startsWith("mcp__");
  const servers = rows.some(ofServer)
    ? await prisma.mcpServer.findMany({
        where: mcpServerIn(actor),
        select: { id: true, slug: true, name: true },
      })
    : [];
  const names = mcpCatalogGroups(servers);
  // A slug can go on with the underscores that end another one, so the longest that fits counts.
  const prefixes = servers
    .map(({ id, slug }) => ({ name: names.get(id)!, prefix: mcpToolName(slug, "").toLowerCase() }))
    .toSorted((a, b) => b.prefix.length - a.prefix.length);
  return rows.map((row) => {
    const { id, matchValue } = row;
    const [longest, next] = ofServer(row)
      ? prefixes.filter(({ prefix }) => matchValue.toLowerCase().startsWith(prefix))
      : [];
    // The member's own server and the organization's can share a slug, and the rule is for both.
    const server = longest?.prefix === next?.prefix ? undefined : longest;
    return {
      id,
      effect: row.effect as ActionApprovalRule["effect"],
      matchKind: row.matchKind as ActionApprovalRule["matchKind"],
      matchValue,
      createdAt: row.createdAt.toISOString(),
      ...(server
        ? { server: { name: server.name, tool: matchValue.slice(server.prefix.length) } }
        : {}),
    };
  });
}
