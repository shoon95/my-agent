import type { AdapterContext, ManagedConnectorProvider } from "@rakazo/adapter-kit";
import { deadlineSignal } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";

/**
 * Marks the person's own accounts the provider reports signed out, so the app offers to connect
 * them again, and connects those it reports working once more. Only the account's state at the
 * provider counts: a failed call says nothing about it, and a listing that fails changes nothing.
 */
export async function settleAppSignIns(
  prisma: PrismaClient,
  provider: ManagedConnectorProvider,
  context: AdapterContext,
): Promise<void> {
  if (!provider.listReconnectRefs) return;
  const { spaceId, userId } = context;
  const own = { spaceId, userId, connectorId: provider.describe().id };
  const rows = await prisma.connection.findMany({
    where: { ...own, status: { in: ["connected", "error"] }, providerRef: { not: null } },
    select: { id: true, status: true, updatedAt: true },
  });
  if (rows.length === 0) return;
  // One that changed while the provider was asked, by a later answer or a new sign-in, stays.
  const unchanged = { OR: rows.map(({ id, updatedAt }) => ({ id, updatedAt })) };
  // The run that asked may end before the answer.
  const asked = { ...context, signal: deadlineSignal(15_000) };
  const signedOut = await provider.listReconnectRefs(asked);
  await prisma.connection.updateMany({
    where: { ...own, ...unchanged, status: "connected", providerRef: { in: signedOut } },
    data: { status: "error" },
  });
  if (!rows.some((row) => row.status === "error")) return;
  const working = provider.listWorkingRefs
    ? await provider.listWorkingRefs(asked)
    : await provider.listConnectedRefs?.(asked);
  await prisma.connection.updateMany({
    where: { ...own, ...unchanged, status: "error", providerRef: { in: working ?? [] } },
    data: { status: "connected" },
  });
}
