import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { runAsSystem, runAsTenant } from "../database/row-security.js";
import { setSpaceSettingOverride } from "../spaces/space-settings.js";
import { listApprovalRules, saveApprovalRule } from "./approval-settings.js";

// The runtime login, so row-level security applies exactly as it does in a deployment.
const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("rules for a connected server's tools (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  const id = `allowance-${randomUUID().slice(0, 8)}`;
  const userId = `${id}-user`;
  const work = { spaceId: `${id}-work`, userId };
  const home = { spaceId: `${id}-home`, userId };
  const create = "mcp__calendar__create_event";
  const remove = "mcp__calendar__delete_event";
  const allowed = [`always_allow ${create}`, `require_approval ${remove}`];

  const connect = (scope: typeof work, slug = "calendar") =>
    runAsTenant(scope, () =>
      prisma.mcpServer.create({
        data: {
          ...scope,
          slug,
          name: slug,
          transport: "streamable_http",
          endpoint: `https://${id}`,
        },
      }),
    );
  const disconnect = (scope: typeof work, serverId: string) =>
    runAsTenant(scope, () => prisma.mcpServer.delete({ where: { id: serverId } }));
  const save = (scope: typeof work, effect: string, matchValue: string) =>
    runAsTenant(scope, () =>
      prisma.$transaction((tx) =>
        saveApprovalRule(tx, scope, { effect, matchKind: "tool", matchValue }),
      ),
    );
  const rules = async (scope: typeof work) =>
    (await runAsTenant(scope, () => listApprovalRules(prisma, scope)))
      .map(({ effect, matchValue }) => `${effect} ${matchValue}`)
      .sort();
  const useOwnCopy = (scope: typeof work, own: boolean) =>
    runAsTenant(scope, () => setSpaceSettingOverride(prisma, scope, "confirmations", own));

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    await runAsSystem("approval rule fixture", async () => {
      const createdAt = new Date();
      const organizationId = id;
      await prisma.organization.create({ data: { id, name: id, slug: id, createdAt } });
      await prisma.user.create({
        data: { id: userId, name: id, email: `${id}@rakazo.test`, emailVerified: false },
      });
      await prisma.member.create({
        data: { id: `${id}-member`, organizationId, userId, role: "owner", createdAt },
      });
      for (const { spaceId } of [work, home]) {
        await prisma.space.create({ data: { id: spaceId, organizationId, name: spaceId } });
        await prisma.spaceMember.create({
          data: { id: `${spaceId}-member`, organizationId, spaceId, userId, createdAt },
        });
      }
    });
  });
  afterAll(async () => {
    if (!prisma) return;
    await runAsSystem("approval rule fixture", async () => {
      await prisma.organization.deleteMany({ where: { id } });
      await prisma.user.deleteMany({ where: { id: userId } });
    });
    await prisma.$disconnect();
    await db.pool.end();
  });

  it.each([
    ["account's", false],
    ["Space's own", true],
  ])("drops an earlier server's allowance from the %s copy, and nothing else", async (_, own) => {
    const elsewhere = await connect(home);
    await useOwnCopy(work, own);
    const first = await connect(work);
    await save(work, "always_allow", create);
    await save(work, "require_approval", remove);
    await save(work, "always_allow", "web_fetch");
    const withFetch = ["always_allow web_fetch", ...allowed].sort();
    expect(await rules(work)).toEqual(withFetch);

    await disconnect(work, first.id);
    const second = await connect(work);
    const [, , asking] = withFetch;
    expect(await rules(work)).toEqual(["always_allow web_fetch", asking]);
    // The other Space still has the server its rule was for, and copying a rule does not renew it.
    if (!own) {
      expect(await rules(home)).toEqual(withFetch);
      await useOwnCopy(work, true);
      expect(await rules(work)).toEqual(["always_allow web_fetch", asking]);
    }
    // Allowed again, now for the new server.
    await save(work, "always_allow", create);
    expect(await rules(work)).toEqual(withFetch);
    await disconnect(work, second.id);
    await disconnect(home, elsewhere.id);
  });
});
