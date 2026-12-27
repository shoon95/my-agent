import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentRunRequest, AgentRuntime, ConnectorTool } from "@rakazo/adapter-kit";
import { ComposioConnector, FakeComposioClient, readGoogleCalendars } from "@rakazo/adapters";
import type { createApp } from "@rakazo/api/app";
import type { ActionApprovalRule, McpServer, RpcOutput, ThreadSnapshot } from "@rakazo/contracts";
import { outgoingDraftAnswer } from "@rakazo/contracts";
import {
  approvalRuleLabel,
  deriveMcpSlug,
  remoteMcpServerEdit,
  remoteMcpServerUpdate,
} from "@rakazo/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import { asSystem } from "../system-db.js";

process.env.WAKEUP_DRIVER = "memory";
process.env.SANDBOX_PROVIDER = "fake";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const origin = "http://127.0.0.1:5173";
const ISSUER = "https://accounts.google.com";
const GMAIL = "https://gmailmcp.googleapis.com/mcp/v1";
const CALENDAR = "https://calendarmcp.googleapis.com/mcp/v1";

const text = { type: "string" };
const TOOLS: Record<string, object[]> = {
  [new URL(GMAIL).host]: [
    {
      name: "search_threads",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object" },
    },
    {
      name: "send_message",
      inputSchema: {
        type: "object",
        properties: { to: { type: "array", items: text }, subject: text, body: text },
      },
    },
  ],
  [new URL(CALENDAR).host]: [
    { name: "create_event", inputSchema: { type: "object", properties: { title: text } } },
  ],
};

const event = (id: string, start: object, end: object, more = {}) => ({
  ...{ id, summary: id, status: "confirmed", start, end },
  ...more,
});
const [ten, eleven] = ["10", "11"].map((hour) => ({ dateTime: `2026-12-23T${hour}:00:00+09:00` }));
const [today, tomorrow] = [{ date: "2026-12-23" }, { date: "2026-12-24" }];
const me = { email: "me@example.test", self: true };
const guests = [me, { email: "Kim@example.test" }, { email: "room@example.test", resource: true }];
/** 실제 응답처럼 일정이 없으면 events 칸이 없고, 구독한 달력은 reader다. */
const CALENDARS: Record<string, object> = {
  "home@example.test": {
    accessRole: "owner",
    events: [
      event("회의", ten!, eleven!, {
        ...{ description: "견적", attendees: guests, location: "3층" },
        conferenceData: { videoEntryPoint: { uri: "https://meet.google.com/abc-defg-hij" } },
      }),
      event("휴가", today!, tomorrow!, { location: "제주" }),
      event("거절", ten!, eleven!, { attendees: [{ ...me, responseStatus: "declined" }] }),
      event("취소", ten!, eleven!, { status: "cancelled" }),
    ],
  },
  "holiday@example.test": { accessRole: "reader", events: [event("공휴일", today!, tomorrow!)] },
  "empty@example.test": { accessRole: "writer" },
};
/** 달력을 읽는 도구의 답. 회사 계정의 달력 하나는 읽지 못한다. */
function calendarAnswer(account: string, name: string, args: { calendarId?: string }) {
  if (name === "list_calendars") {
    const ids = account.startsWith("work") ? ["broken@example.test"] : Object.keys(CALENDARS);
    return { calendars: ids.map((id) => ({ id })) };
  }
  return name === "list_events" ? CALENDARS[args.calendarId!] : undefined;
}

const body = async (request: IncomingMessage) => {
  let sent = "";
  for await (const chunk of request) sent += chunk;
  return sent;
};

/** 로그인 화면과 메일·일정 도구를 가진 가짜 Google. 로그인할 때 고른 계정이 토큰 이름에 남는다. */
function fakeGoogle() {
  const calls: string[] = [];
  /** Google에서 접근을 끊은 계정. 다시 로그인하기 전까지 토큰이 통하지 않는다. */
  const revoked = new Set<string>();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://google.test");
    const host = String(request.headers["x-real-host"]);
    const json = (value: unknown, status = 200, headers = {}) =>
      response
        .writeHead(status, { "content-type": "application/json", ...headers })
        .end(JSON.stringify(value));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource"))
      return json({ resource: `https://${host}/mcp/v1`, authorization_servers: [ISSUER] });
    if (url.pathname.startsWith("/.well-known/"))
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      });
    if (url.pathname === "/token") {
      const account = new URLSearchParams(await body(request)).get("code");
      if (!account) return json({ error: "invalid_grant" }, 400);
      revoked.delete(account);
      return json({
        access_token: `token-${account}`,
        refresh_token: `refresh-${account}`,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    const account = /^Bearer token-(.+)$/.exec(request.headers.authorization ?? "")?.[1];
    if (!account || revoked.has(account)) return json({}, 401, { "www-authenticate": "Bearer" });
    if (request.method !== "POST") return response.writeHead(405).end();
    const { id, method, params } = JSON.parse(await body(request));
    if (id === undefined) return response.writeHead(202).end();
    if (method === "tools/call") calls.push(`${account}:${params.name}`);
    const read = method === "tools/call" && calendarAnswer(account, params.name, params.arguments);
    json({
      jsonrpc: "2.0",
      id,
      result:
        method === "initialize"
          ? {
              protocolVersion: params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "fake-google", version: "1" },
            }
          : method === "tools/list"
            ? { tools: TOOLS[host] }
            : { content: [{ type: "text", text: read ? JSON.stringify(read) : "ok" }] },
    });
  });
  return { server, calls, revoked };
}

/** 모델 대신, 보낸 말에 적힌 도구를 연결된 계정마다 한 번씩 부른다. */
const seen: ConnectorTool[] = [];
const runtime: AgentRuntime = {
  describe: () => ({
    id: "scripted",
    contractVersion: "1",
    adapterVersion: "0.1.0",
    capabilities: { streaming: true, compaction: false, tools: true, scripted: true },
  }),
  abort: async () => {},
  async *run(request: AgentRunRequest) {
    const wanted = request.tools.filter((tool) =>
      request.prompt.includes(`call ${tool.route?.toolName}`),
    );
    seen.splice(0, seen.length, ...wanted);
    for (const [index, tool] of wanted.entries()) {
      const { properties = {} } = tool.inputSchema as { properties?: object };
      const values = { to: ["friend@example.test"], subject: "점심", body: "먹자", title: "점심" };
      yield {
        type: "tool",
        name: tool.name,
        args: Object.fromEntries(Object.entries(values).filter(([key]) => key in properties)),
        executionId: `${request.runId}:${index}`,
      };
    }
    yield { type: "done", text: "done" };
  },
};

describe.skipIf(!databaseUrl)("two Google accounts, from sign-in to the approval card", () => {
  const google = fakeGoogle();
  const apps = new FakeComposioClient();
  let dataDir: string;
  let handles: Awaited<ReturnType<typeof createApp>>;
  let cookie: string;
  let botId: string;

  const clients = {
    [`${ISSUER}/`]: {
      client_id: "fixture",
      client_secret: "fixture-secret",
      servers: [new URL(GMAIL).origin, new URL(CALENDAR).origin],
    },
  };
  const encryptionKey = "offline-google-accounts-encryption-key";
  const network: NonNullable<Parameters<typeof createApp>[0]>["remoteConnectors"] = {
    resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
    fetch: (input, init) => {
      const { port } = google.server.address() as AddressInfo;
      const request = new Request(input, init);
      const url = new URL(request.url);
      const headers = new Headers(request.headers);
      headers.set("x-real-host", url.host);
      return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: init?.body,
        signal: request.signal,
      });
    },
  };

  const post = (url: string, value: unknown) =>
    handles.app.request(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(value),
    });
  async function rpc<T>(procedure: string, json: unknown = {}): Promise<T> {
    const response = await post(`/rpc/${procedure}`, { json });
    const answer = await response.text();
    if (!response.ok) throw new Error(`${procedure}: ${answer}`);
    return JSON.parse(answer).json;
  }
  const servers = () => rpc<McpServer[]>("mcp/servers/list");
  const connection = async () =>
    (await servers()).map(({ name, oauthStatus }) => `${name}: ${oauthStatus}`);

  /** 로그인 화면에서 `account`를 고른 것과 같다. 로그인 주소에 붙은 prompt를 돌려준다. */
  async function signIn(started: RpcOutput<"mcp/oauth/begin">, account: string) {
    if (started.status !== "authorization_required") throw new Error(started.status);
    const { searchParams } = new URL(started.authorizationUrl);
    await rpc("mcp/oauth/complete", {
      sessionId: started.sessionId,
      state: searchParams.get("state"),
      code: account,
    });
    return searchParams.get("prompt");
  }
  const connect = (name: string, endpoint: string) =>
    rpc<{ server: McpServer; signIn: RpcOutput<"mcp/oauth/begin"> }>("mcp/servers/connect", {
      name,
      endpoint,
      client: "mobile",
      offerSetup: true,
    });
  const rename = (server: McpServer, name: string) =>
    rpc("mcp/servers/update", {
      id: server.id,
      config: remoteMcpServerUpdate(server, { ...remoteMcpServerEdit(server), name }),
    });
  const signInAgain = async (serverId: string, account: string) =>
    signIn(await rpc("mcp/oauth/begin", { serverId, client: "mobile" }), account);
  async function addAccount(server: McpServer, name: string, account: string) {
    const added = await rpc<McpServer>("mcp/servers/addAccount", { id: server.id, name });
    return { added, prompt: await signInAgain(added.id, account) };
  }

  /** 봇에게 말하고, 승인 카드가 뜰 때마다 제목을 적고 허용한다. */
  async function ask(
    prompt: string,
    allow: "allow" | "always" = "allow",
    switchAccount?: () => Promise<void>,
  ) {
    google.calls.length = 0;
    const cards: string[] = [];
    const { runId } = await rpc<{ runId: string }>("threads/send", { botId, text: prompt });
    await vi.waitFor(
      async () => {
        const chat = await rpc<ThreadSnapshot>("threads/get", { botId });
        for (const message of chat.messages)
          for (const block of message.blocks)
            if (block.kind === "ask" && block.status === "pending") {
              const draft = block.outgoingDraft;
              cards.push(draft ? `${draft.source} draft` : block.text);
              const answer = draft ? outgoingDraftAnswer(draft.values) : allow;
              await switchAccount?.();
              await rpc("threads/answer", { botId, runId, messageId: message.id, answer });
            }
        const run = await asSystem(handles.prisma).run.findUniqueOrThrow({ where: { id: runId } });
        // 카드가 보여 준 계정이 아니면 허용한 일을 실행하지 않는다.
        expect(run.status, run.error ?? "").toBe(switchAccount ? "failed" : "completed");
      },
      { timeout: 20_000, interval: 50 },
    );
    return { cards: cards.sort(), calls: google.calls.toSorted() };
  }

  beforeAll(async () => {
    await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
    dataDir = await mkdtemp(path.join(tmpdir(), "google-accounts-"));
    const { createApp } = await import("@rakazo/api/app");
    handles = await createApp({
      databaseUrl: databaseUrl!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      signupsEnabled: "true",
      runtime,
      composio: new ComposioConnector({ client: apps }),
      encryptionKey,
      mcpOAuthDefaultClients: clients,
      remoteConnectors: network,
    });
    cookie = sessionCookieHeader(
      await post("/api/auth/sign-up/email", {
        email: `accounts-${Date.now()}@example.test`,
        password: "test-password-123",
        name: "Owner",
      }),
    );
    botId = (await rpc<{ id: string }>("bots/create", { name: "비서", instructions: "" })).id;
    await discardBotIntroRun(handles, cookie, botId);
  }, 60_000);
  afterAll(async () => {
    await handles?.stop();
    google.server.closeAllConnections();
    await new Promise((resolve) => google.server.close(resolve));
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  it("keeps each account's sign-in, name and card apart, and leaves the rest when one goes", async () => {
    const first = await connect("Gmail", GMAIL);
    await signIn(first.signIn, "home");
    await rename(first.server, "Gmail (개인)");
    const second = await addAccount(first.server, "회사", "work");
    expect(second.prompt).toContain("select_account");
    const calendar = await connect("Google Calendar", CALENDAR);
    await signIn(calendar.signIn, "home-calendar");
    await rename(calendar.server, "Google Calendar (개인)");
    await addAccount(calendar.server, "회사", "work-calendar");
    expect(await connection()).toEqual([
      "Gmail (개인): connected",
      "Gmail (회사): connected",
      "Google Calendar (개인): connected",
      "Google Calendar (회사): connected",
    ]);

    // 읽기는 카드 없이, 계정마다 자기 로그인으로 나간다. 모델이 보는 설명에도 계정 이름이 있다.
    expect(await ask("call search_threads")).toEqual({
      cards: [],
      calls: ["home:search_threads", "work:search_threads"],
    });
    expect(seen.map((tool) => tool.description.split("\n")[0]).sort()).toEqual([
      'Account: "Gmail (개인)"',
      'Account: "Gmail (회사)"',
    ]);
    expect(await ask("call send_message")).toEqual({
      cards: ["Gmail (개인) draft", "Gmail (회사) draft"],
      calls: ["home:send_message", "work:send_message"],
    });
    expect(await ask("call create_event")).toEqual({
      cards: [
        "Allow Google Calendar (개인) create event → 점심?",
        "Allow Google Calendar (회사) create event → 점심?",
      ],
      calls: ["home-calendar:create_event", "work-calendar:create_event"],
    });

    // 한 계정의 로그인이 끊겨도 다른 계정은 그대로이고, 다시 로그인할 때도 계정을 고르게 한다.
    google.revoked.add("home");
    expect((await ask("call search_threads")).calls).toEqual(["work:search_threads"]);
    expect(await connection()).toContain("Gmail (개인): reconnect");
    expect(await connection()).toContain("Gmail (회사): connected");
    expect(await signInAgain(first.server.id, "home")).toContain("select_account");
    expect((await ask("call search_threads")).calls).toContain("home:search_threads");

    // 첫 계정을 해제해도 남은 계정은 로그인과 이름을 지키고, 새 계정을 더할 수 있다.
    await rpc("mcp/servers/remove", { id: first.server.id });
    const [left] = await servers();
    expect(left).toMatchObject({ id: second.added.id, name: "Gmail (회사)", accountOfId: null });
    expect(await ask("call send_message")).toEqual({
      cards: ["Gmail (회사) draft"],
      calls: ["work:send_message"],
    });
    const third = await addAccount(left!, "동호회", "club");
    expect(third.added.name).toBe("Gmail (동호회)");
    expect((await ask("call search_threads")).calls).toEqual([
      "club:search_threads",
      "work:search_threads",
    ]);
  }, 90_000);

  it("asks again for an account that takes the name of one that was removed", async () => {
    for (const server of await servers()) await rpc("mcp/servers/remove", { id: server.id });
    const first = await connect("Google Calendar", CALENDAR);
    await signIn(first.signIn, "home-calendar");
    await rename(first.server, "Google Calendar (개인)");
    const work = await addAccount(first.server, "회사", "work-calendar");
    expect((await ask("call create_event", "always")).cards).toHaveLength(2);
    expect((await ask("call create_event")).cards).toEqual([]);

    // "항상 허용" 목록은 도구 이름 속의 id가 아니라, 카드에 나온 계정 이름을 보여 준다.
    const rules = () => rpc<ActionApprovalRule[]>("approvalRules/list");
    const named = async () => (await rules()).map(approvalRuleLabel).sort();
    const home = "Create event · Google Calendar (개인)";
    expect(await named()).toEqual([home, "Create event · Google Calendar (회사)"]);
    const [rule] = await rules();
    const { matchKind, matchValue } = rule!;
    const saved = { effect: "always_allow", matchKind, matchValue };
    expect(await rpc("approvalRules/set", saved)).toEqual(rule);
    const { rules: effective } =
      await rpc<RpcOutput<"approvalRules/effective">>("approvalRules/effective");
    expect(effective).toEqual(await rules());

    // "항상 허용"은 해제한 계정의 것이다. 같은 이름으로 다른 구글 계정을 더하면 다시 묻는다.
    await rpc("mcp/servers/remove", { id: work.added.id });
    await addAccount(first.server, "회사", "club-calendar");
    expect(await named()).toEqual([home, expect.not.stringContaining("회사")]);
    expect(await ask("call create_event")).toEqual({
      cards: ["Allow Google Calendar (회사) create event → 점심?"],
      calls: ["club-calendar:create_event", "home-calendar:create_event"],
    });

    // 첫 계정을 해제하고 처음부터 다시 연결해도 다시 묻는다.
    for (const server of await servers()) await rpc("mcp/servers/remove", { id: server.id });
    const again = await connect("Google Calendar", CALENDAR);
    await signIn(again.signIn, "club-calendar");
    expect((await ask("call create_event")).cards).toEqual([
      "Allow Google Calendar create event → 점심?",
    ]);
  }, 90_000);

  it("asks again for another account behind the same tool names, but not for a connection that goes on", async () => {
    for (const server of await servers()) await rpc("mcp/servers/remove", { id: server.id });
    // 웹의 "서버 직접 추가"와 봇의 서버 추가는 이름으로 slug를 만들어, 다시 더해도 도구 이름이 같다.
    const add = async (account: string) => {
      const name = "Google Calendar";
      const config = { slug: deriveMcpSlug(name), name, transport: "streamable_http", headers: {} };
      const server = await rpc<McpServer>("mcp/servers/create", { ...config, endpoint: CALENDAR });
      await signInAgain(server.id, account);
      return server;
    };
    const card = "Allow Google Calendar create event → 점심?";
    const { id } = await add("home-calendar");
    const allowed = { cards: [], calls: ["home-calendar:create_event"] };
    expect((await ask("call create_event", "always")).cards).toEqual([card]);
    expect(await ask("call create_event")).toEqual(allowed);

    // 같은 연결을 이어 쓰면 규칙도 이어진다.
    const change = async (edit: object, enabled = true) => {
      const server = (await servers()).find((row) => row.id === id)!;
      const config = remoteMcpServerUpdate(server, { ...remoteMcpServerEdit(server), ...edit });
      await rpc("mcp/servers/update", { id, config: { ...config, enabled } });
    };
    await change({}, false);
    expect((await ask("call create_event")).calls).toEqual([]);
    await change({});
    expect(await ask("call create_event")).toEqual(allowed);
    await change({ name: "내 캘린더" });
    expect(await ask("call create_event")).toEqual(allowed);
    await change({ name: "Google Calendar", endpoint: `${CALENDAR}/me` });
    await signInAgain(id, "home-calendar");
    expect(await ask("call create_event")).toEqual(allowed);

    // 웹의 "연결 해제"는 서버를 남기고 로그인만 끊는다. 다음 로그인은 다른 계정일 수 있다.
    const switchTo = async (account: string) => {
      await rpc("mcp/oauth/disconnect", { serverId: id });
      await signInAgain(id, account);
    };
    await switchTo("club-calendar");
    const club = { cards: [card], calls: ["club-calendar:create_event"] };
    expect(await ask("call create_event", "always")).toEqual(club);
    expect(await ask("call create_event")).toEqual({ ...club, cards: [] });

    // 카드를 열어 둔 사이에 계정이 바뀌면, 그 카드의 "항상 허용"은 새 계정에 이어지지 않는다.
    await switchTo("home-calendar");
    const late = await ask("call create_event", "always", () => switchTo("club-calendar"));
    expect(late).toEqual({ ...club, calls: [] });
    expect(await ask("call create_event")).toEqual(club);

    await rpc("mcp/servers/remove", { id });
    await add("work-calendar");
    const work = { cards: [card], calls: ["work-calendar:create_event"] };
    expect(await ask("call create_event")).toEqual(work);
    // 새 계정에도 "항상 허용"을 누르면 그때부터 묻지 않는다.
    expect(await ask("call create_event", "always")).toEqual(work);
    expect(await ask("call create_event")).toEqual({ ...work, cards: [] });
  }, 90_000);

  it("reads the person's own calendars for the briefing, and what is left when an account ends", async () => {
    for (const server of await servers()) await rpc("mcp/servers/remove", { id: server.id });
    const system = asSystem(handles.prisma);
    const { userId, spaceId } = await system.bot.findUniqueOrThrow({ where: { id: botId } });
    const source = {
      ENCRYPTION_KEY: encryptionKey,
      MCP_OAUTH_DEFAULT_CLIENTS: JSON.stringify(clients),
    };
    const range = { from: new Date("2026-12-22T15:00Z"), to: new Date("2026-12-23T15:00Z") };
    const read = () => {
      const signal = AbortSignal.timeout(20_000);
      return readGoogleCalendars(handles.prisma, userId!, range, signal, source, network);
    };
    expect(await read()).toEqual({ events: [], missed: false });

    // 조직이 함께 쓰는 연결은 봇이 쓸 수 있어도 본인 일정이 아니라, 읽어 보지도 않는다.
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: spaceId } });
    const kind = { slug: "team-calendar", name: "팀 캘린더", transport: "streamable_http" };
    const team = await system.mcpServer.create({
      data: { ...kind, endpoint: CALENDAR, organizationId },
    });
    expect(await read()).toEqual({ events: [], missed: false });
    await system.mcpServer.delete({ where: { id: team.id } });

    const home = await connect("Google Calendar", CALENDAR);
    await signIn(home.signIn, "home-calendar");
    const plain = { allDay: false, notes: "", people: [] };
    const events = [
      {
        ...{ id: "회의", title: "회의", start: ten!.dateTime, end: eleven!.dateTime },
        ...{ ...plain, notes: "견적", people: ["kim@example.test"] },
        ...{ meeting: "https://meet.google.com/abc-defg-hij", place: "3층" },
      },
      {
        ...{ id: "휴가", title: "휴가", start: "2026-12-23", end: "2026-12-24" },
        ...{ ...plain, allDay: true, meeting: "", place: "제주" },
      },
    ];
    const { id } = home.server;
    const known = async () => {
      const { revision } = await system.mcpServer.findUniqueOrThrow({ where: { id } });
      return events.map((event) => ({
        ...{ connection: `${id}/${revision}`, calendar: "home@example.test" },
        ...event,
      }));
    };
    const first = await known();
    expect(await read()).toEqual({ events: first, missed: false });

    // 한 계정을 읽지 못해도 다른 계정의 일정은 온다.
    await addAccount(home.server, "회사", "work-calendar");
    expect(await read()).toEqual({ events: first, missed: true });

    // 구글에서 접근을 끊으면 앱에도 다시 로그인하라고 나온다.
    google.revoked.add("home-calendar");
    expect(await read()).toEqual({ events: [], missed: true });
    expect(await connection()).toContain("Google Calendar: reconnect");
    await signInAgain(home.server.id, "home-calendar");
    // 다시 로그인하면 다른 계정일 수 있어 연결 값도 달라진다.
    expect(await known()).not.toEqual(first);
    expect((await read()).events).toEqual(await known());

    // 멈춘 공간의 것은 읽지 않는다.
    await system.space.update({ where: { id: spaceId }, data: { pausedAt: new Date() } });
    expect(await read()).toEqual({ events: [], missed: false });
    await system.space.update({ where: { id: spaceId }, data: { pausedAt: null } });
  }, 90_000);

  it("asks again once an app is signed in to again, as it may be another account", async () => {
    const app = { connectorId: "composio", provider: "GOOGLECALENDAR", displayName: "캘린더" };
    const connectApp = async () => {
      const begun = await rpc<{ connectionId: string }>("connections/begin", app);
      await rpc("connections/complete", begun);
      return begun;
    };
    const action = "call GOOGLECALENDAR_EMULATED_ACTION";
    const connection = await connectApp();
    expect((await ask(action, "always")).cards).toHaveLength(1);
    expect((await ask(action)).cards).toEqual([]);
    await rpc("connections/rename", { ...connection, displayName: "내 캘린더" });
    expect((await ask(action)).cards).toEqual([]);
    // 로그인이 만료된 연결에 다시 로그인하면 같은 줄이지만, 누구의 계정인지 알 수 없어 다시 묻는다.
    const { connectionId: id } = connection;
    await asSystem(handles.prisma).connection.update({ where: { id }, data: { status: "error" } });
    expect((await connectApp()).connectionId).toBe(id);
    expect((await ask(action, "always")).cards).toHaveLength(1);
    expect((await ask(action)).cards).toEqual([]);

    // 해제하면 새 계정이 같은 줄과 도구 이름을 물려받지만, 허용은 물려받지 않는다.
    await rpc("connections/revoke", connection);
    expect((await connectApp()).connectionId).toBe(id);
    expect((await ask(action, "always")).cards).toHaveLength(1);
    expect((await ask(action)).cards).toEqual([]);
    expect(apps.executions).toHaveLength(7);
  }, 90_000);
});
