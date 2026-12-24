import { randomUUID } from "node:crypto";
import type { AdapterContext, ManagedConnectorProvider } from "@rakazo/adapter-kit";
import { asSystem, bootstrapUserSpace, createDb, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { settleAppSignIns } from "./app-sign-ins.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("app accounts the provider says are signed out (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  beforeAll(() => {
    db = createDb(url!);
  });
  afterAll(async () => {
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  async function setup() {
    const system = asSystem(db.prisma);
    const person = async () => {
      const id = randomUUID();
      await system.user.create({ data: { id, name: "Fixture", email: `${id}@rakazo.test` } });
      return { userId: id, ...(await bootstrapUserSpace(system, { id })) };
    };
    const [me, other] = [await person(), await person()];
    const actor = { spaceId: me.spaceId, userId: me.userId };
    const rows: Record<string, string> = {};
    const add = async (name: string, status: string, providerRef: string | null, more = {}) => {
      const row = { connectorId: "test", provider: "gmail", displayName: name };
      const data = { ...actor, ...row, status, providerRef, ...more };
      rows[(await system.connection.create({ data })).id] = name;
    };
    const statuses = async () => {
      const where = { id: { in: Object.keys(rows) } };
      const found = await system.connection.findMany({ where });
      return Object.fromEntries(found.map((row) => [row.displayName, row.status]));
    };
    const provider = {
      describe: () => ({ id: "test" }),
      listReconnectRefs: vi.fn(async ({ signal }: AdapterContext) => {
        signal.throwIfAborted();
        return ["dead"];
      }),
      listConnectedRefs: vi.fn(async (): Promise<string[] | undefined> => ["live"]),
    };
    const settle = () =>
      runAsTenant(actor, () => {
        // The run that asked is already over.
        const signal = AbortSignal.abort();
        const context: AdapterContext = { ...actor, operationId: "run", traceId: "run", signal };
        const managed = provider as unknown as ManagedConnectorProvider;
        return settleAppSignIns(db.prisma, managed, context);
      });
    return { me, other, add, statuses, provider, settle };
  }

  it("changes only the person's own rows whose account the provider names", async () => {
    const { me, other, add, statuses, settle } = await setup();
    await add("signed out", "connected", "dead");
    await add("working", "connected", "live");
    await add("unknown", "connected", "neither");
    await add("works again", "error", "live");
    await add("still signed out", "error", "dead");
    await add("failed sign-in", "error", null);
    await add("signing in", "pending", "dead");
    await add("removed", "revoked", "live");
    await add("other app service", "connected", "dead", { connectorId: "another" });
    await add("other person", "connected", "dead", { userId: other.userId });
    await add("other Space", "connected", "dead", { spaceId: other.spaceId });
    const space = await asSystem(db.prisma).space.findUniqueOrThrow({ where: { id: me.spaceId } });
    const shared = { spaceId: null, userId: null, organizationId: space.organizationId };
    await add("organization", "connected", "dead", shared);
    await settle();
    await expect(statuses()).resolves.toEqual({
      "signed out": "error",
      working: "connected",
      unknown: "connected",
      "works again": "connected",
      "still signed out": "error",
      "failed sign-in": "error",
      "signing in": "pending",
      removed: "revoked",
      "other app service": "connected",
      "other person": "connected",
      "other Space": "connected",
      organization: "connected",
    });
  });

  it("asks for the working accounts of a provider whose signed-in ones it cannot tell", async () => {
    const { add, statuses, provider, settle } = await setup();
    await add("works again", "error", "live");
    provider.listConnectedRefs.mockResolvedValue(undefined);
    await settle();
    expect((await statuses())["works again"]).toBe("error");
    Object.assign(provider, { listWorkingRefs: async () => ["live"] });
    await settle();
    expect((await statuses())["works again"]).toBe("connected");
  });

  it("leaves an account alone that changed while the provider was asked", async () => {
    const { add, statuses, provider, settle } = await setup();
    await add("signed out meanwhile", "connected", "live");
    await add("signed in meanwhile", "connected", "dead");
    await add("still signed out", "error", "other");
    const save = (providerRef: string, status: string) =>
      asSystem(db.prisma).connection.updateMany({
        where: { providerRef },
        data: { status, updatedAt: new Date(Date.now() + 1_000) },
      });
    // Another bot's later answer is saved first, and the person signs in again.
    provider.listReconnectRefs.mockImplementationOnce(async () => {
      await save("live", "error");
      await save("dead", "connected");
      return ["dead", "other"];
    });
    await settle();
    await expect(statuses()).resolves.toEqual({
      "signed out meanwhile": "error",
      "signed in meanwhile": "connected",
      "still signed out": "error",
    });
    await settle();
    await expect(statuses()).resolves.toEqual({
      "signed out meanwhile": "connected",
      "signed in meanwhile": "error",
      "still signed out": "error",
    });
  });

  it("changes nothing when the provider cannot say, and asks only about accounts there are", async () => {
    const { add, statuses, provider, settle } = await setup();
    await add("failed sign-in", "error", null);
    await settle();
    expect(provider.listReconnectRefs).not.toHaveBeenCalled();
    await add("account", "connected", "dead");
    const outages = [
      new DOMException("Timed out", "TimeoutError"),
      Object.assign(new Error("Too many requests"), { status: 429 }),
      Object.assign(new Error("Unavailable"), { status: 503 }),
    ];
    for (const outage of outages) {
      provider.listReconnectRefs.mockRejectedValueOnce(outage);
      await expect(settle()).rejects.toBe(outage);
      expect((await statuses()).account).toBe("connected");
    }
    provider.listReconnectRefs.mockResolvedValue([]);
    await settle();
    expect((await statuses()).account).toBe("connected");
    // Nothing is signed out, so there is nothing to look for among the working ones.
    expect(provider.listConnectedRefs).not.toHaveBeenCalled();
  });
});
