import { mcpCatalogGroups, mcpToolName } from "@rakazo/adapters";
import type { ActionApprovalRule, Actor } from "@rakazo/contracts";
import { parseRoutineToolRuleValue } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  mcpServerIn,
  routineActorVisibleWhere,
  safeIsSpaceOwner,
  visibleBotWhere,
} from "@rakazo/db";

type StoredRule = Omit<
  ActionApprovalRule,
  "effect" | "matchKind" | "createdAt" | "server" | "routine"
> & {
  effect: string;
  matchKind: string;
  createdAt: Date;
};

/**
 * Saved rules as apps list them. A rule for a connected server's tool holds the server's slug,
 * which can be an id nobody knows, so it also gets the name that the approval card showed.
 * 자동 실행 하나의 규칙은 id만 담고 있어 그 이름을 함께 준다.
 */
export async function listedApprovalRules(
  prisma: Pick<PrismaClient, "mcpServer" | "routine" | "spaceMember">,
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
  const routineOf = ({ matchKind, matchValue }: StoredRule) =>
    matchKind === "tool" ? parseRoutineToolRuleValue(matchValue)?.routineId : undefined;
  const routineIds = rows.flatMap((row) => routineOf(row) ?? []);
  // 규칙은 아무 id로나 저장할 수 있으니, 볼 수 있는 자동 실행만 이름을 준다.
  const routines = routineIds.length
    ? await prisma.routine.findMany({
        where: {
          id: { in: routineIds },
          spaceId: actor.spaceId,
          bot: visibleBotWhere(actor.userId, await safeIsSpaceOwner(prisma, actor)),
          AND: [routineActorVisibleWhere(actor.userId)],
        },
        select: { id: true, name: true },
      })
    : [];
  return rows.map((row) => {
    const { id, matchValue } = row;
    const [longest, next] = ofServer(row)
      ? prefixes.filter(({ prefix }) => matchValue.toLowerCase().startsWith(prefix))
      : [];
    // The member's own server and the organization's can share a slug, and the rule is for both.
    const server = longest?.prefix === next?.prefix ? undefined : longest;
    const routine = routines.find((candidate) => candidate.id === routineOf(row));
    return {
      id,
      effect: row.effect as ActionApprovalRule["effect"],
      matchKind: row.matchKind as ActionApprovalRule["matchKind"],
      matchValue,
      createdAt: row.createdAt.toISOString(),
      ...(server
        ? { server: { name: server.name, tool: matchValue.slice(server.prefix.length) } }
        : {}),
      ...(routine ? { routine: { name: routine.name } } : {}),
    };
  });
}
