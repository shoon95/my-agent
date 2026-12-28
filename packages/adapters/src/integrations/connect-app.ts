import type {
  AdapterContext,
  ConnectorCatalogItem,
  ManagedConnectorProvider,
} from "@rakazo/adapter-kit";
import type { McpSourcePreset } from "@rakazo/contracts";
import { spaceToolKey } from "@rakazo/contracts";
import {
  appConnectCard,
  MCP_PRESET_CONNECTOR_ID,
  matchAppCatalog,
  matchesAppConnection,
  mcpAllowsApprovedAppsOnly,
  mcpPresetCatalogItem,
  mcpPresetClientRequirement,
  normalizeMcpEndpoint,
  presetsOutsideCatalog,
} from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  allowedCapabilityInstallWhere,
  appendEventInTransaction,
  assertToolAllowed,
  createThreadMessageInTransaction,
  mcpServerIn,
  organizationPolicyForSpace,
  personalOrOrganizationItemIn,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  ToolNotAllowedError,
  usableMcpServerIn,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { appRegistrationId, registrationKind } from "../mcp/app-registration/app-registrations.js";
import {
  registrationSteps,
  registrationTarget,
} from "../mcp/app-registration/registration-target.js";
import { MCP_DYNAMIC_REGISTRATION_UNSUPPORTED } from "../mcp/mcp-server-health.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { loadOrganizationReconnectCheck } from "./connection-context.js";
import { DEFAULT_CONNECTOR_ID } from "./connector-registry.js";

type PresetDb = Pick<PrismaClient, "capabilityInstall" | "mcpServer" | "space" | "spacePolicy">;

const RECENT_MESSAGES = 50;

export const APPROVED_APPS_ONLY =
  "This service's own sign-in accepts only apps it has approved, so there is no sign-in card to show.";
export const APP_NOT_LISTED = "No such app is available in the connector catalog.";
/** 공식 로그인이 막힌 서비스를 봇이 다른 길로 쓰는 순서. */
export const CONNECT_BLOCKED = `That is not the end: get the work done yourself, in this order.
1. Read the service's official API docs with web_search and web_fetch. If users can make their own key, make one on its site with save_new_key and call the API with secret_request.
2. Otherwise do the work on its website in your browser.
Ask the user only to sign in on your screen, with request_takeover, and to approve. Don't send them links, settings or keys to handle.`;
/** 목록에 없는 서비스를 봇이 스스로 연결하는 순서. */
export const CONNECT_UNLISTED = `That is not the end: connect the service yourself, in this order.
1. Look for the service's own remote MCP server with find_tool, then with web_search and web_fetch in its official docs. Use only an address on the service's own domain, and pass it as app to connect_app.
2. If it has none, read its official API docs, make a key on its site with save_new_key, and call the API with secret_request.
3. If it gives no key either, do the work on its website in your browser.
Ask the user only to sign in on your screen, with request_takeover, and to approve. Don't send them links, settings or keys to handle.`;

function presetKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function installPresetId(config: unknown): string | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const preset = (config as { preset?: unknown }).preset;
  return typeof preset === "string" && preset.trim() ? preset.trim().toLowerCase() : null;
}

/**
 * Built-in MCP presets as catalog entries, marked connected when the user (or their organization)
 * already has a matching install or MCP server with a saved credential (any saved one for a preset
 * that needs no credential). Fixed-URL presets match by endpoint; editable-URL presets match by
 * default endpoint, saved preset id, or server name/slug.
 */
export async function mcpPresetCatalogItems(
  prisma: PresetDb,
  scope: { spaceId: string; userId: string },
  presets: readonly McpSourcePreset[],
): Promise<ConnectorCatalogItem[]> {
  if (presets.length === 0) return [];
  const [installsAllowed, serversAllowed, policy] = await Promise.all([
    allowedCapabilityInstallWhere(prisma, scope.spaceId),
    usableMcpServerIn(prisma, scope),
    organizationPolicyForSpace(prisma, scope.spaceId),
  ]);
  const [installs, servers] = await Promise.all([
    prisma.capabilityInstall.findMany({
      where: { ...personalOrOrganizationItemIn(scope), kind: "mcp", AND: [installsAllowed] },
      select: { source: true, secretId: true, config: true },
    }),
    prisma.mcpServer.findMany({
      where: { ...serversAllowed, endpoint: { not: null } },
      select: { endpoint: true, secretId: true, name: true, slug: true },
    }),
  ]);
  const saved = [
    ...installs.map((row) => ({
      url: normalizeMcpEndpoint(row.source),
      secretId: row.secretId,
      presetId: installPresetId(row.config),
      nameKey: null as string | null,
      slugKey: null as string | null,
    })),
    ...servers.map((row) => ({
      url: normalizeMcpEndpoint(row.endpoint),
      secretId: row.secretId,
      presetId: null as string | null,
      nameKey: row.name ? presetKey(row.name) : null,
      slugKey: row.slug ? presetKey(row.slug) : null,
    })),
  ];
  const eligibleRows = (noAuth: boolean) =>
    noAuth ? saved : saved.filter((row) => Boolean(row.secretId));
  return presets.flatMap((preset) => {
    const rows = eligibleRows(Boolean(preset.noAuth));
    const fixedUrl = normalizeMcpEndpoint(preset.url);
    let connected: boolean;
    if (fixedUrl !== null) {
      connected = rows.some((row) => row.url === fixedUrl);
    } else {
      const defaultUrl = normalizeMcpEndpoint(preset.defaultUrl);
      const id = preset.id.toLowerCase();
      const idKey = presetKey(preset.id);
      const nameKey = presetKey(preset.name);
      connected = rows.some(
        (row) =>
          (defaultUrl !== null && row.url === defaultUrl) ||
          row.presetId === id ||
          row.nameKey === nameKey ||
          row.slugKey === idKey,
      );
    }
    return connected || policy.allowPersonalMcp ? [mcpPresetCatalogItem(preset, connected)] : [];
  });
}

/** Append preset entries not already offered by a managed connector catalog. */
export function appendPresetsOutsideCatalog(
  managed: readonly ConnectorCatalogItem[],
  presets: readonly ConnectorCatalogItem[],
): ConnectorCatalogItem[] {
  if (presets.length === 0) return [...managed];
  return [
    ...managed,
    ...presetsOutsideCatalog(
      presets.map((entry) => ({ ...entry, id: entry.slug })),
      managed,
    ),
  ];
}

export async function isMcpPresetConnected(
  prisma: PresetDb,
  scope: { spaceId: string; userId: string },
  preset: McpSourcePreset,
): Promise<boolean> {
  const items = await mcpPresetCatalogItems(prisma, scope, [preset]);
  return items[0]?.connected === true;
}

/** 로그인하려면 앱을 먼저 등록해야 하는 서버면, 카드 대신 봇이 할 일. */
export async function registrationNeeded(
  deps: Pick<
    ExecutorDeps,
    "prisma" | "inspectMcpOAuth" | "mcpOAuthRedirectUri" | "hasDefaultMcpOAuthClient"
  >,
  context: Pick<AdapterContext, "spaceId" | "userId" | "signal">,
  endpoint: string,
  app: string,
) {
  // 연결이 막힌 조직이면 서버에 묻지도 등록하지도 않고, 연결할 때의 거절을 그대로 받는다.
  const policy = await organizationPolicyForSpace(deps.prisma, context.spaceId);
  if (!policy.allowPersonalMcp) return undefined;
  // 관리자가 넣은 기본 앱이 있으면 로그인할 때 그것을 쓴다.
  if (await deps.hasDefaultMcpOAuthClient?.(endpoint)) return undefined;
  const target = await registrationTarget(deps, endpoint, context.signal);
  const redirectUri = deps.mcpOAuthRedirectUri;
  if (!target || !redirectUri) return undefined;
  if (await appRegistrationId(deps.prisma, context.userId, target.kind)) return undefined;
  return {
    status: "registration_needed" as const,
    message: registrationSteps(target, { app, endpoint, redirectUri }),
  };
}

/** Catalog data is the only source of card content; serialize dedupe with the message write. */
export async function connectApp(
  deps: {
    prisma: PrismaClient;
    events: ThreadEvents;
    hasDefaultMcpOAuthClient?: (endpoint: string) => Promise<boolean>;
  } & Pick<ExecutorDeps, "inspectMcpOAuth" | "mcpOAuthRedirectUri">,
  providers: ManagedConnectorProvider[],
  context: AdapterContext,
  target: { id: string; spaceId: string; threadId: string; botId: string },
  app: unknown,
  effectId: string,
  presets: readonly McpSourcePreset[] = [],
  /** 봇이 이 실행에서 앱 등록을 대신 할 수 있는지. */
  botRegisters = false,
) {
  if (typeof app !== "string" || !app.trim() || app.length > 100) {
    return { error: "Provide an app name or slug of at most 100 characters." };
  }
  const managedCatalog = (
    await Promise.all(
      providers.map(async (provider) => {
        try {
          const query = await provider.catalog(context, app.trim());
          // A provider's text search may not recognize a featured alias such as gcal.
          const entries = matchAppCatalog(query, app) ? query : await provider.catalog(context);
          return entries
            .filter((entry) => entry.connectorId === provider.describe().id)
            .map((entry) => {
              const shared = context.connectedConnections?.some(
                (connection) =>
                  connection.organizationId &&
                  connection.connectorId === entry.connectorId &&
                  connection.externalId.toLowerCase() === entry.slug.toLowerCase(),
              );
              return shared ? { ...entry, connected: true } : entry;
            });
        } catch {
          return [];
        }
      }),
    )
  ).flat();
  const presetCatalog = presets.length
    ? await mcpPresetCatalogItems(deps.prisma, context, presets)
    : [];
  const catalog = appendPresetsOutsideCatalog(managedCatalog, presetCatalog);
  // An app connected through any provider counts, even if another provider lists it first.
  const entry =
    matchAppCatalog(
      catalog.filter((item) => item.connected),
      app,
    ) ?? matchAppCatalog(catalog, app);
  if (!entry) return { error: APP_NOT_LISTED };
  try {
    await assertToolAllowed(deps.prisma, context, [spaceToolKey("app", entry.slug)]);
  } catch (error) {
    if (error instanceof ToolNotAllowedError) return { error: error.message };
    throw error;
  }
  const provider = providers.find((provider) => provider.describe().id === entry.connectorId);
  const matching = context.connectedConnections?.filter(
    (row) =>
      row.connectorId === entry.connectorId &&
      row.externalId.toLowerCase() === entry.slug.toLowerCase(),
  );
  const sharedAccounts = matching?.filter((row) => row.organizationId) ?? [];
  const shared = sharedAccounts[0];
  const orgOnly = shared && !matching?.some((row) => !row.organizationId);
  const checkShared =
    orgOnly && provider
      ? await bestEffort(
          "check organization app sign-in",
          loadOrganizationReconnectCheck(provider, {
            ...context,
            organizationId: shared.organizationId,
          }),
        )
      : undefined;
  const reconnect = orgOnly
    ? checkShared &&
      sharedAccounts.every((row) =>
        checkShared({ provider: entry.slug, providerRef: row.providerRef ?? null }),
      )
    : entry.connected && ((await provider?.needsReconnect?.(context, entry.slug)) ?? false);
  const preset =
    entry.connectorId === MCP_PRESET_CONNECTOR_ID
      ? presets.find((candidate) => candidate.id.toLowerCase() === entry.slug.toLowerCase())
      : undefined;
  const oauthEndpoint = preset?.signIn && !preset.deviceFlow && preset.url;
  if (entry.connected && !reconnect && (orgOnly || (!provider && !oauthEndpoint)))
    return { status: "connected", accessVerified: false };

  // A saved OAuth client alone can mark a preset connected, even before sign-in succeeds.
  const parent = oauthEndpoint
    ? (
        await deps.prisma.mcpServer.findMany({
          where: {
            ...mcpServerIn(context),
            userId: context.userId,
            organizationId: null,
            enabled: true,
            accountOfId: null,
            endpoint: { not: null },
            transport: { not: "stdio" },
          },
          select: {
            id: true,
            endpoint: true,
            spaceId: true,
            installId: true,
            secretId: true,
            healthMessage: true,
          },
          orderBy: { createdAt: "asc" },
        })
      ).find(
        (server) => normalizeMcpEndpoint(server.endpoint) === normalizeMcpEndpoint(oauthEndpoint),
      )
    : undefined;
  // A saved secret may already contain a client. Let sign-in discover whether setup is needed.
  const presetUrl = parent?.secretId ? undefined : preset?.url;
  const requirement = mcpPresetClientRequirement(presetUrl);
  const hasClient =
    presetUrl && requirement
      ? ((await bestEffort(
          "check the MCP OAuth client",
          (async () =>
            ((await deps.hasDefaultMcpOAuthClient?.(presetUrl)) ?? false) ||
            (await appRegistrationId(deps.prisma, context.userId, registrationKind(presetUrl))) !==
              null)(),
        )) ?? false)
      : false;
  if (oauthEndpoint && presetUrl && !hasClient && botRegisters) {
    const needed = await registrationNeeded(deps, context, presetUrl, entry.slug);
    if (needed) return needed;
  }
  // 지난번 로그인에서 우리 앱을 받지 않은 서비스도 같은 단추를 다시 보여 주지 않는다.
  const refusedBefore =
    !requirement && parent?.healthMessage === MCP_DYNAMIC_REGISTRATION_UNSUPPORTED;
  if (
    oauthEndpoint &&
    (refusedBefore || (!parent?.secretId && mcpAllowsApprovedAppsOnly(oauthEndpoint)))
  )
    return { error: APPROVED_APPS_ONLY };
  const block = {
    ...appConnectCard({ ...entry, connected: false }),
    ...(oauthEndpoint ? { requestedByUserId: context.userId } : {}),
    ...(orgOnly && reconnect ? { organizationConnectionId: shared.id } : {}),
    ...(parent
      ? parent.spaceId === context.spaceId && !parent.installId
        ? { accountParentId: parent.id }
        : { accountServerId: parent.id }
      : {}),
  };
  const committed = await deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR UPDATE`;
    const nonce = `connect-app:${effectId}`;
    const replayed = await tx.message.findFirst({
      where: { threadId: target.threadId, clientNonce: nonce },
      select: { id: true, blocks: true },
    });
    // A later request needs a card tied to its own run, even when the app is the same.
    const recent = replayed
      ? [replayed]
      : await tx.message.findMany({
          where: {
            threadId: target.threadId,
            runId: target.id,
            clientNonce: { startsWith: "connect-app:" },
          },
          select: { id: true, blocks: true },
          orderBy: { createdAt: "desc" },
          take: RECENT_MESSAGES,
        });
    for (const message of recent) {
      for (const candidate of storedMessageBlocks(message)) {
        if (
          matchesAppConnection(candidate, entry.connectorId, entry.slug, DEFAULT_CONNECTOR_ID) &&
          candidate.organizationConnectionId === block.organizationConnectionId
        )
          return candidate.status;
      }
    }
    if (replayed) return "pending" as const;
    const message = await createThreadMessageInTransaction(tx, {
      threadId: target.threadId,
      botId: target.botId,
      runId: target.id,
      role: "bot",
      blocks: [block],
      clientNonce: nonce,
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: target.spaceId,
      threadId: target.threadId,
      botId: target.botId,
      runId: target.id,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks: [block] },
    });
    return event;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (committed === "connected") return { status: "connected", accessVerified: false };
  if (committed !== "pending")
    await deps.events.notify(
      target.threadId,
      committed.seq,
      committed.firstResponse ? target.id : undefined,
    );
  const shown =
    committed !== "pending" ? "Connection card shown." : "Connection card already shown.";
  if (reconnect) {
    return {
      status: "pending",
      message: `${shown} The saved connection gives this app no tools, so the user must reconnect it. Wait for them to do so.`,
    };
  }
  if (requirement && !hasClient) {
    if (!requirement.requiresClientSecret)
      return {
        status: "pending",
        message: `${shown} The user needs an OAuth client ID only. Connect opens setup with the redirect URI and provider guide. Wait for the user to finish setup.`,
      };
    const hasComposio = presets.some((candidate) => candidate.id === "composio");
    return {
      status: "pending",
      message: hasComposio
        ? `${shown} Connecting directly requires an OAuth client ID and secret (clicking Connect on the card opens an inline setup form with the redirect URI and setup links). Alternatively, the user can connect Composio for 1-click sign-in without creating an OAuth app — mention both options and wait for them.`
        : `${shown} Connecting requires an OAuth client ID and secret (clicking Connect on the card opens an inline setup form with the redirect URI and setup links). Wait for the user to finish setup.`,
    };
  }
  return {
    status: "pending",
    message: `${shown} Wait for the user to connect the app.`,
  };
}
