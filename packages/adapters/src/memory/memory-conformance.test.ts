import { afterEach, describe, expect, it, vi } from "vitest";
import { assertMemoryProviderSettings, createMemoryProvider } from "./memory-provider-factory.js";
import type { MemoryProviderId } from "./memory-providers.js";
import { memoryProviders } from "./memory-providers.js";

const ctx = {
  operationId: "memory",
  traceId: "memory",
  spaceId: "space-1",
  userId: "user-1",
  botId: "bot-1",
  signal: new AbortController().signal,
};

/** Saved connections for the shared suite. Nothing here reaches a real server. */
interface MemoryConformanceFixture {
  /** Settings and credentials as prepare saves them, for a server on a public address. */
  settings: Record<string, string>;
  credentials: Record<string, string>;
  /** The settings for a server the operator runs at this address. Absent for a hosted-only service. */
  selfHosted?(server: string): Record<string, string>;
  /** From a self-hosted connection, another value for every field that scopes the credentials. */
  elsewhere: Record<string, string>;
}

const LAN_SERVER = "https://192.168.1.20";
const PUBLIC_SERVER = "https://memory.example.com";
/** A public-looking name whose DNS answer is a private address. */
const REBOUND_SERVER = "https://rebound.example.com";
/** Nothing listens on port 1, so a request is refused at once without leaving this machine. */
const CLOSED_SERVER = "http://127.0.0.1:1";
const OTHER_SERVER = "https://memory.example.org";
const key = { apiKey: "test-memory-key" };

/** Keyed by every provider id, so a provider without an offline fixture fails typecheck. */
const fixtures: Record<MemoryProviderId, MemoryConformanceFixture> = {
  supermemory: {
    settings: { mode: "cloud" },
    credentials: key,
    selfHosted: (baseUrl) => ({ mode: "local", baseUrl }),
    elsewhere: { mode: "cloud", baseUrl: OTHER_SERVER },
  },
  serenity: {
    settings: { endpoint: `${PUBLIC_SERVER}/mcp`, allowWrites: "true" },
    credentials: { token: "test-memory-token" },
    selfHosted: (server) => ({ endpoint: `${server}/mcp`, allowWrites: "true" }),
    elsewhere: { endpoint: `${OTHER_SERVER}/mcp` },
  },
  honcho: {
    settings: { mode: "cloud", workspaceId: "workspace-1" },
    credentials: key,
    selfHosted: (baseUrl) => ({ mode: "local", baseUrl, workspaceId: "workspace-1" }),
    elsewhere: {
      mode: "cloud",
      baseUrl: OTHER_SERVER,
      workspaceId: "workspace-2",
      userPeerId: "peer-2",
    },
  },
  hindsight: {
    settings: { mode: "cloud" },
    credentials: key,
    selfHosted: (baseUrl) => ({ mode: "local", baseUrl }),
    elsewhere: { mode: "cloud", baseUrl: OTHER_SERVER, recallBanks: "other-bank" },
  },
  mnemoverse: {
    settings: {},
    credentials: key,
    elsewhere: {},
  },
};

/** DNS answers for the suite: the rebound name is private, every other name public. */
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async (hostname: string) => [
    { address: hostname.startsWith("rebound.") ? "10.0.0.5" : "203.0.113.10", family: 4 },
  ]),
}));

/** Any request fails the test: the suite never needs a server. */
function blockNetwork() {
  const fetch = vi.fn(async () => {
    throw new TypeError("fetch failed");
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const ids = Object.keys(fixtures) as MemoryProviderId[];

describe.each(ids)("%s memory conformance", (id) => {
  const definition = memoryProviders[id];
  const fixture = fixtures[id];
  const selfHosted = fixture.selfHosted;

  it("accepts its saved settings and names the connection", () => {
    expect(() => assertMemoryProviderSettings(id, fixture.settings)).not.toThrow();
    expect(definition.settings.connectionLabel(fixture.settings).trim()).not.toBe("");
  });

  it("builds an adapter that describes itself and versions its connection", () => {
    const provider = definition.create(fixture.settings, fixture.credentials, "version-1");
    const { id: described, capabilities } = provider.describe();
    expect(described).toBe(id);
    expect(capabilities).toMatchObject({
      recall: true,
      save: true,
      purgeHistory: true,
      sharedScope: true,
    });
    if (provider.retainConversation) {
      const other = definition.create(fixture.settings, fixture.credentials, "version-2");
      expect(provider.connectionIdentity).toBeTruthy();
      expect(other.connectionIdentity).not.toBe(provider.connectionIdentity);
    }
  });

  it("needs no consent for its hosted service", () => {
    expect(definition.requiresPrivateEndpoint(fixture.settings)).toBe(false);
    // A fixture without a self-hosted form is only valid for a service with no address to set.
    if (!selfHosted) {
      expect(definition.settings.fields.filter((field) => field.kind === "url")).toEqual([]);
      expect(definition.classifySettings).toBeUndefined();
    }
  });

  it.runIf(selfHosted)(
    "needs the operator's consent only for a server on a private address",
    () => {
      expect(definition.requiresPrivateEndpoint(selfHosted!(LAN_SERVER))).toBe(true);
      expect(definition.requiresPrivateEndpoint(selfHosted!(CLOSED_SERVER))).toBe(true);
    },
  );

  it.runIf(selfHosted)(
    "decides consent by the address a self-hosted server resolves to",
    async () => {
      const fetch = blockNetwork();
      const needsConsent = async (server: string) =>
        definition.requiresPrivateEndpoint(
          (await definition.classifySettings?.(selfHosted!(server))) ?? selfHosted!(server),
        );
      expect(await needsConsent(PUBLIC_SERVER)).toBe(false);
      expect(await needsConsent(LAN_SERVER)).toBe(true);
      expect(await needsConsent(CLOSED_SERVER)).toBe(true);
      expect(await needsConsent(REBOUND_SERVER)).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.runIf(selfHosted)(
    "refuses a private server without consent before sending anything",
    async () => {
      const fetch = blockNetwork();
      for (const server of [LAN_SERVER, REBOUND_SERVER]) {
        await expect(
          definition.prepare(selfHosted!(server), fixture.credentials, {
            allowPrivateEndpoint: false,
          }),
        ).rejects.toThrow();
      }
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("moves the credential target when any field that scopes the credentials changes", () => {
    const scoping = definition.settings.fields
      .filter((field) => field.scopesSecrets)
      .map((field) => field.key);
    expect(Object.keys(fixture.elsewhere).sort()).toEqual(scoping.sort());
    const settings = selfHosted ? selfHosted(PUBLIC_SERVER) : fixture.settings;
    const target = definition.credentialTarget(settings);
    expect(definition.credentialTarget({ ...settings })).toBe(target);
    for (const [key, value] of Object.entries(fixture.elsewhere)) {
      expect(definition.credentialTarget({ ...settings, [key]: value }), key).not.toBe(target);
    }
  });

  it("sends no personal number or password, except in a fact the person asked to save", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sent.push(`${url} ${init?.body ?? ""}`);
      if (body.jsonrpc !== "2.0") return Response.json({});
      if (body.id === undefined) return new Response(null, { status: 202 });
      const result =
        body.method === "initialize"
          ? {
              protocolVersion: body.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "memory", version: "1" },
            }
          : {
              content: [
                { type: "text", text: '{"facts":[{"fact_id":"fact-1","fact":"Likes tea"}]}' },
              ],
            };
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    });
    // The MCP client reaches a public address through its own transport, a local one through fetch.
    const settings = id === "serenity" ? selfHosted!(CLOSED_SERVER) : fixture.settings;
    const provider = createMemoryProvider(id, settings, fixture.credentials, "version-1");
    const said = "여권번호 M12345678, 계좌 신한은행 110-123-456789, 현관 비밀번호: 2580*";
    const to = { scope: "isolated", botId: "bot-1" } as const;
    await provider.recall({ ...to, query: said, limit: 5 }, ctx);
    await provider.reflect?.({ ...to, query: said }, ctx);
    await provider.forget?.({ ...to, id: "fact-1", reason: said }, ctx);
    await provider.save({ ...to, content: said, source: { kind: "history", generation: 1 } }, ctx);
    await provider.retainConversation?.(
      {
        ...to,
        botName: "Ada",
        userName: "Mina",
        threadId: "thread-1",
        conversation: "direct",
        generation: 1,
        runId: "run-1",
        turns: [
          { role: "user", content: said, timestamp: "2026-12-22T00:00:00.000Z" },
          { role: "assistant", content: said, timestamp: "2026-12-22T00:00:01.000Z" },
        ],
      },
      ctx,
    );
    expect(sent.filter((request) => /M12345678|110-123|2580/.test(request))).toEqual([]);
    expect(sent.join("\n")).toContain("[redacted]");

    // Checked when the bot asks to save it, so what gets here is what the person asked for.
    const asked = { content: "여권번호 M12345678", source: { kind: "durable" } } as const;
    await provider.save({ ...to, ...asked }, ctx);
    expect(sent.join("\n")).toContain("M12345678");
  });

  it("answers with a failure, not an exception, when its server cannot be reached", async () => {
    blockNetwork();
    const provider = definition.create(
      selfHosted ? selfHosted(CLOSED_SERVER) : fixture.settings,
      fixture.credentials,
      "version-1",
    );
    const recalled = await provider.recall(
      { query: "favourite colour", scope: "isolated", botId: "bot-1", limit: 5 },
      ctx,
    );
    expect(recalled.ok).toBe(false);
    const saved = await provider.save(
      {
        content: "Likes green.",
        scope: "isolated",
        botId: "bot-1",
        source: { kind: "durable" },
      },
      ctx,
    );
    expect(saved.ok).toBe(false);
  });
});
