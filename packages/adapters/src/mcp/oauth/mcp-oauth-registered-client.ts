import type { SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { persistPreparedSecret } from "../../secrets/secret-persistence.js";
import { botCanRegister, registeredClientFor } from "../app-registration/app-registrations.js";
import type { McpOAuthDefaultClientSource } from "./mcp-oauth-default-clients.js";
import { defaultListsServer } from "./mcp-oauth-default-clients.js";
import { McpOAuthRefusedError } from "./mcp-oauth-errors.js";
import type { OAuthMaterial } from "./mcp-oauth-material.js";
import { signInStarted } from "./mcp-oauth-material.js";
import { commitMaterial, lockMcpOAuthMaterial, snapshotMaterial } from "./mcp-oauth-storage.js";

type StoredSecret = { id: string; ciphertext: string };
type OwnedServer = {
  id: string;
  endpoint: string | null;
  userId: string | null;
  organizationId: string | null;
};
type Deps = {
  server: OwnedServer;
  context: { spaceId: string; userId: string };
  prisma: PrismaClient;
  secrets: SecretStore;
  defaultClients: McpOAuthDefaultClientSource;
  read: (secret: StoredSecret) => Promise<OAuthMaterial>;
  put: (material: OAuthMaterial) => Promise<StoredSecret>;
};

/** 봇이 이 사람 대신 등록해 둔 앱이 있으면 그 앱으로 로그인한다. 이미 쓰는 앱이나 로그인은 바꾸지 않는다. */
export async function prepareRegisteredClient({ server, context, ...deps }: Deps) {
  if (!botCanRegister(server.endpoint)) return;
  if (server.organizationId || server.userId !== context.userId) return;
  if (defaultListsServer(await deps.defaultClients.load(), server.endpoint)) return;
  const snapshot = await deps.prisma.$transaction((tx) =>
    snapshotMaterial(tx, server.id, context, server.endpoint),
  );
  const material: OAuthMaterial = snapshot.secret ? await deps.read(snapshot.secret) : {};
  if (signInStarted(material)) return;
  const client = await registeredClientFor(
    deps.prisma,
    deps.secrets,
    context.userId,
    server.endpoint,
  );
  if (!client) return;
  // 앱 없이 시도하다 만 흔적은 새 로그인에 쓰지 않는다.
  if (material.oauth) {
    delete material.oauth;
    material.oauthGeneration = (material.oauthGeneration ?? 0) + 1;
  }
  material.oauthClient = client;
  const stored = await deps.put(material);
  const committed = await persistPreparedSecret(deps.prisma, deps.secrets, stored, () =>
    deps.prisma.$transaction(async (tx) => {
      await lockMcpOAuthMaterial(tx, server.id);
      const saved = await commitMaterial(tx, server.id, context, snapshot, stored, true);
      if (!saved) throw new McpOAuthRefusedError("The account changed. Try signing in again.");
      return saved;
    }),
  );
  return { material, secretId: stored.id, revision: committed.revision };
}
