import { toolAllowsStandingApproval, toolAsksInEveryMode } from "@rakazo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectBuiltinToolsForRun } from "../../runs/tools/run-tool-selection.js";
import { EncryptedSecretStore } from "../../secrets/secrets.js";
import { SAVE_APP_REGISTRATION } from "./app-registration.tool-definition.js";
import {
  appRegistrationId,
  botCanRegister,
  GOOGLE_KIND,
  GOOGLE_REGISTRATION_URL,
  registeredClientFor,
  saveAppRegistration,
} from "./app-registrations.js";
import { appRegistrationTools, prepareAppRegistration } from "./save-app-registration.js";

const redirectUri = "https://moa.example.test/mcp/oauth/callback";
const clientId = "123456789012-abc123def456.apps.googleusercontent.com";
const clientSecret = `GOCSPX-${"a1B2".repeat(7)}`;
const agreement = "I agree to the Google API Services: User Data Policy";
const input = { ref: "e3", agreement_ref: "e2" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type Row = { id: string; userId: string; kind: string; ciphertext: string };

function setup(shown: string[] = [`Client ID ${clientId}\nClient secret ${clientSecret}`]) {
  const elements = [
    { ref: "e1", role: "textbox", name: "URIs 1", value: redirectUri },
    { ref: "e2", role: "checkbox", name: agreement, value: "unchecked" },
    { ref: "e3", role: "button", name: "Continue" },
  ];
  const page = { url: GOOGLE_REGISTRATION_URL, title: "Set up", tree: "Set up", elements };
  const later = [...shown];
  let pressed = false;
  const browser = {
    snapshot: vi.fn(async () => {
      if (pressed) page.tree = later.shift() ?? page.tree;
      return { ...page };
    }),
    act: vi.fn(async (_computer: unknown, _request: { actions: Array<{ ref: string }> }) => {
      pressed = true;
      page.tree = later.shift() ?? "Working";
      return { ok: true, completed: 2, ...page };
    }),
    navigate: vi.fn(async (_computer: unknown, request: { url: string }) => ({
      url: request.url,
      title: "Home",
    })),
  };
  let rows: Row[] = [];
  const secret = {
    findFirst: async ({ where }: { where: Row }) =>
      rows.find((row) => row.userId === where.userId && row.kind === where.kind),
    findMany: async ({ where }: { where: Row }) =>
      rows.filter((row) => row.userId === where.userId && row.kind === where.kind),
    deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
      rows = rows.filter((row) => !where.id.in.includes(row.id));
    },
    create: async ({ data }: { data: Row }) => rows.push(data),
  };
  const prisma = {
    secret,
    space: { findUniqueOrThrow: async () => ({ organization: { allowPersonalMcp: true } }) },
    externalEffect: { findFirst: vi.fn(async (): Promise<unknown> => null) },
    taughtSkill: { findFirst: async () => null },
    computer: { findUnique: async () => ({ newKeyPages: {}, controlFence: 0 }) },
    $executeRaw: async () => 1,
    $transaction: async (work: (tx: unknown) => unknown) => work(prisma),
  };
  const store = new EncryptedSecretStore("test-key".repeat(8));
  const secrets: string[] = [];
  const ctx = {
    deps: { prisma, secretStore: store, mcpOAuthRedirectUri: redirectUri },
    run: { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1" },
    bot: { id: "bot-1" },
    context: { signal: new AbortController().signal },
    computer: {
      stored: { id: "c1", scope: "dedicated" },
      checkpoint: { markDirty: () => {} },
      get: async () => ({ id: "c1" }),
    },
    providers: { browser },
    runId: "run-1",
    trust: {
      loadApprovalRules: async () => [],
      searchResultUrls: new Set<string>(),
      loadSharedUrls: async () => [],
      loadTrustedSites: async () => new Set(["acme.com"]),
    },
    tools: {},
    secrets,
    state: {
      reply: { pendingProgress: "", redactor: { finish: () => "" } },
      screen: { unchangedVisualStreak: { count: 0 }, turn: { mustLook: false } },
    },
  };
  const approve = async (args: Record<string, unknown> = input) =>
    prepareAppRegistration(ctx as never, args);
  const run = async (args: Record<string, unknown>) => {
    const result = appRegistrationTools[SAVE_APP_REGISTRATION]!(
      ctx as never,
      { name: SAVE_APP_REGISTRATION, args, finish: async (value: unknown) => value } as never,
    ) as Promise<Record<string, unknown>>;
    await vi.runAllTimersAsync();
    return result;
  };
  const both = async () => {
    const prepared = await approve();
    if ("error" in prepared) throw new Error(prepared.error);
    return run(prepared.args);
  };
  return {
    page,
    elements,
    deps: ctx.deps,
    browser,
    trust: ctx.trust,
    prisma,
    store,
    secrets,
    rows: () => rows,
    approve,
    run,
    both,
  };
}

describe("save_app_registration", () => {
  it("주인이 직접 쓴 대화에서만, 매번 물어보고 쓴다", () => {
    const offered = (trigger: string) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: true,
        groupId: null,
        trigger,
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
      }).some(({ name }) => name === SAVE_APP_REGISTRATION);
    expect(offered("user")).toBe(true);
    for (const trigger of ["routine", "webhook", "peer"]) expect(offered(trigger)).toBe(false);
    expect(toolAsksInEveryMode(SAVE_APP_REGISTRATION)).toBe(true);
    expect(toolAllowsStandingApproval(SAVE_APP_REGISTRATION)).toBe(false);
  });

  it("카드에 동의할 내용을 그대로 보이고, 그 전에는 아무것도 누르지 않는다", async () => {
    const { approve, browser } = setup();
    const prepared = await approve();
    if ("error" in prepared) throw new Error(prepared.error);
    const { title, lines } = prepared.summary;
    expect([title, ...lines].map((line) => (typeof line === "string" ? line : line.text))).toEqual([
      "Register this app with Google for you?",
      "Lets you connect by signing in: Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Chat",
      `You agree to: ${agreement}`,
      "Button to press: Continue",
    ]);
    expect(browser.act).not.toHaveBeenCalled();
  });

  it("동의와 단추를 누르고 두 값을 저장하지만 돌려주지는 않는다", async () => {
    const done = setup(["Working", clientId, `${clientId} ${clientSecret}`]);
    const result = await done.both();
    expect(result).toMatchObject({ saved: true });
    expect(JSON.stringify(result)).not.toMatch(/GOCSPX|googleusercontent/);
    const request = done.browser.act.mock.calls[0]?.[1];
    expect(request?.actions.map(({ ref }) => ref)).toEqual(["e2", "e3"]);
    expect(done.secrets).toContain(clientSecret);
    expect(JSON.stringify(done.rows())).not.toContain(clientSecret);
    expect(done.browser.navigate).toHaveBeenCalledOnce();

    const client = (endpoint: string, userId = "user-1") =>
      registeredClientFor(done.prisma as never, done.store, userId, endpoint);
    expect(await client("https://docsmcp.googleapis.com/mcp/v1")).toMatchObject({
      client_id: clientId,
      client_secret: clientSecret,
      authorization_server: "https://accounts.google.com/",
      scope: expect.stringContaining("auth/documents"),
      authorization_params: "access_type=offline&prompt=consent",
    });
    // 다른 사람과 다른 사이트에는 주지 않는다.
    expect(await client("https://docsmcp.googleapis.com/mcp/v1", "user-2")).toBeUndefined();
    expect(await client("https://docsmcp.googleapis.com.example.test/mcp")).toBeUndefined();
    expect(await appRegistrationId(done.prisma as never, "user-2")).toBeNull();
  });

  it("숫자가 없는 비밀 값도 저장한다", async () => {
    const { both } = setup([`${clientId} GOCSPX-${"aBcD".repeat(7)}`]);
    expect(await both()).toMatchObject({ saved: true });
  });

  it("동의 칸만 눌리고 단추는 안 눌렸으면 기다리지 않고 알린다", async () => {
    const { both, browser, page, rows } = setup();
    browser.act.mockResolvedValue({ ok: false, completed: 1, uncertain: false, ...page } as never);
    expect((await both()).error).toContain("untick the agreement");
    expect(browser.navigate).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it("전에 저장한 등록을 바꾸면 카드에 알린다", async () => {
    const again = setup();
    const card = await again.approve();
    if ("error" in card) throw new Error(card.error);
    // 카드를 낼 때 없던 등록이 그사이 생겼으면 바꾸지 않는다.
    again.rows().push({ id: "s1", userId: "user-1", kind: GOOGLE_KIND, ciphertext: "c" });
    expect((await again.run(card.args)).error).toContain("was not pressed");
    const replacing = await again.approve();
    if ("error" in replacing) throw new Error(replacing.error);
    expect(JSON.stringify(replacing.summary)).toContain("replaces the registration");
    // 바꾸겠다고 승인한 등록이 다른 것으로 바뀌었어도 그대로 둔다.
    again.rows()[0]!.id = "s2";
    expect((await again.run(replacing.args)).error).toContain("was not pressed");
  });

  it("값을 기다리는 동안 다른 봇이 먼저 등록했으면 지우지 않는다", async () => {
    const { both, browser, rows } = setup();
    const press = browser.act.getMockImplementation()!;
    browser.act.mockImplementation(async (...args) => {
      rows().push({ id: "other", userId: "user-1", kind: GOOGLE_KIND, ciphertext: "c" });
      return press(...args);
    });
    expect((await both()).error).toContain("could not be saved");
    expect(rows().map(({ id }) => id)).toEqual(["other"]);
  });

  it("이미 켜진 칸은 이름이 무엇이든 카드에 보인다", async () => {
    const { approve, elements } = setup();
    elements.push({ ref: "e4", role: "checkbox", name: "Use for an AI agent", value: "checked" });
    const prepared = await approve();
    if ("error" in prepared) throw new Error(prepared.error);
    expect(JSON.stringify(prepared.summary)).toContain("Use for an AI agent");
    // 이름이 없거나 길어 카드에 다 못 보이면 거절한다.
    for (const name of ["", "x".repeat(200)]) {
      elements.at(-1)!.name = name;
      expect(await approve()).toHaveProperty("error");
    }
    elements.pop();
    for (let i = 0; i < 8; i++)
      elements.push({ ref: `c${i}`, role: "checkbox", name: "x".repeat(199), value: "checked" });
    expect(await approve()).toHaveProperty("error");
  });

  it("도우미가 200자에서 잘랐을 수 있는 동의 문구는 거절한다", async () => {
    const { approve, elements } = setup();
    elements[1]!.name = agreement.padEnd(199, "x");
    expect(await approve()).toHaveProperty("summary");
    elements[1]!.name = `${agreement.padEnd(250, "x")} and more`.slice(0, 200);
    expect(await approve()).toHaveProperty("error");
  });

  it("있던 앱의 번호가 본문에서 바뀌었으면 누르지 않는다", async () => {
    const { page, elements, approve, run } = setup();
    page.tree = `Client ID ${clientId}`;
    elements[2]!.name = "Add secret";
    elements.splice(1, 1);
    const prepared = await approve({ ref: "e3" });
    if ("error" in prepared) throw new Error(prepared.error);
    page.tree = "Client ID 999-other.apps.googleusercontent.com";
    expect((await run(prepared.args)).error).toContain("was not pressed");
  });

  it("비밀 값을 끝내 못 읽으면 저장하지 않는다", async () => {
    const { both, rows, browser } = setup([clientId]);
    expect((await both()).error).toContain("nothing was saved");
    expect(rows()).toEqual([]);
    expect(browser.navigate).toHaveBeenCalledOnce();
  });

  it("다시 등록하면 전에 저장한 것을 바꾼다", async () => {
    const { prisma, store, rows } = setup();
    const save = async (id: string) =>
      saveAppRegistration(
        { prisma: prisma as never, secretStore: store },
        { userId: "user-1", spaceId: "space-1" },
        { clientId: id, clientSecret },
        await appRegistrationId(prisma as never, "user-1"),
      );
    await save("old");
    await save("new");
    expect(rows()).toHaveLength(1);
    const client = await registeredClientFor(
      prisma as never,
      store,
      "user-1",
      "https://gmailmcp.googleapis.com/mcp/v1",
    );
    expect(client?.client_id).toBe("new");
  });

  it("있던 앱에 비밀 값만 더해도 화면에 보이던 앱 번호와 함께 저장한다", async () => {
    const { page, elements, approve, run } = setup([`${clientId} ${clientSecret}`]);
    page.tree = `Client ID ${clientId}`;
    elements[2]!.name = "Add secret";
    elements.splice(1, 1);
    const prepared = await approve({ ref: "e3" });
    if ("error" in prepared) throw new Error(prepared.error);
    expect(await run(prepared.args)).toMatchObject({ saved: true });
  });

  it("앱을 새로 만들었는데 새 앱 번호를 못 읽으면 전에 보이던 번호로 저장하지 않는다", async () => {
    const { page, both, rows } = setup([`${clientId} ${clientSecret}`]);
    page.tree = `Client ID ${clientId}`;
    expect((await both()).error).toContain("nothing was saved");
    expect(rows()).toEqual([]);
  });

  it("구글의 등록 화면이 아니거나, 돌아올 주소가 다르거나, 다른 단추면 거절한다", async () => {
    const wrong: Array<(on: ReturnType<typeof setup>) => void> = [
      ({ page }) => {
        page.url = "https://console.cloud.google.com.example.test/auth/overview";
      },
      ({ page }) => {
        page.url = "https://console.cloud.google.com/billing/linkedaccount";
      },
      ({ elements }) => {
        elements[0]!.value = "https://elsewhere.example.test/callback";
      },
      ({ elements }) => {
        elements[2]!.name = "Delete client";
      },
      ({ elements }) => {
        elements[1]!.value = "checked";
      },
      ({ elements }) => {
        elements.push({ ref: "e4", role: "textbox", name: "URIs 2", value: "https://x.example/" });
      },
    ];
    for (const change of wrong) {
      const on = setup();
      change(on);
      expect(await on.approve()).toEqual({ error: expect.stringContaining("can't be used") });
    }
  });

  it("동의 칸을 알리지 않으면 이미 켜 두었어도 거절한다", async () => {
    for (const value of ["checked", "unchecked"]) {
      const { approve, elements } = setup();
      elements[1]!.value = value;
      expect(await approve({ ref: "e3" })).toHaveProperty("error");
    }
  });

  it("승인 뒤 동의 내용, 프로젝트, 돌아올 주소가 바뀌었으면 누르지 않는다", async () => {
    const changes: Array<(on: ReturnType<typeof setup>) => void> = [
      ({ elements }) => {
        elements[1]!.name = "I agree to something else";
      },
      ({ page }) => {
        page.url += "&project=other";
      },
      ({ elements }) => {
        elements.push({ ref: "e4", role: "textbox", name: "URIs 2", value: `${redirectUri}/2` });
      },
    ];
    for (const change of changes) {
      const on = setup();
      const prepared = await on.approve();
      if ("error" in prepared) throw new Error(prepared.error);
      change(on);
      expect((await on.run(prepared.args)).error).toContain("was not pressed");
      expect(on.browser.act).not.toHaveBeenCalled();
    }
  });

  it("칸이 많아 잘린 화면에서도 필요한 칸을 찾아 읽는다", async () => {
    const { page, elements, browser, approve } = setup();
    // 도우미처럼, 물은 말이 이름이나 값에 있는 칸만 준다.
    const asked = (query: string) =>
      elements.filter((item) =>
        `${item.name} ${item.value ?? ""}`.toLowerCase().includes(query.toLowerCase()),
      );
    let cut = "";
    browser.snapshot.mockImplementation((async (_computer: unknown, request: { query?: string }) =>
      request.query
        ? { ...page, tree: cut, elements: asked(request.query) }
        : { ...page, tree: "[controls: showing 80 of 140. ]\nSet up", elements: [] }) as never);
    expect(await approve()).toHaveProperty("summary");
    // 처음 화면에서 잘린 다른 사이트의 주소도 찾아 거절한다.
    elements.push({ ref: "e4", role: "textbox", name: "URIs 2", value: "https://x.example/" });
    expect(await approve()).toHaveProperty("error");
    elements.pop();
    expect(await approve()).toHaveProperty("summary");
    // 답까지 잘리면 다 봤다고 할 수 없다.
    cut = '[controls matching "http": showing 80 of 90]';
    expect(await approve()).toHaveProperty("error");
    cut = "";
  });

  it("필요한 칸이 다 보여도, 나머지를 찾는 검색에 답을 못 받으면 거절한다", async () => {
    const { page, elements, browser, approve } = setup();
    let failed: object = {};
    browser.snapshot.mockImplementation((async (_computer: unknown, request: { query?: string }) =>
      request.query
        ? { ...page, tree: "", elements: [], ...(request.query === "http" ? failed : {}) }
        : { ...page, tree: "[controls: showing 80 of 140. ]\nSet up", elements }) as never);
    expect(await approve()).toHaveProperty("summary");
    for (failed of [{ error: "The page could not be read" }, { fallback: true }, { url: "" }])
      expect(await approve()).toHaveProperty("error");
  });

  describe("처음 보는 서비스", () => {
    const server = "https://mcp.acme.com/v1";
    const secret = "f3a9c1d27b8e4f60a1b2c3d4e5f60718";
    const there = { ref: "e3", server };
    const other = (shown: string[], button = "Show") => {
      const on = setup(shown);
      on.page.url = "https://developers.acme.com/apps/77";
      on.page.tree = "Client ID\n1203456789012345\nClient secret\n••••••••";
      on.elements.splice(0, 2);
      on.elements[0]!.name = button;
      Object.assign(on.deps, {
        inspectMcpOAuth: async () => ({
          oauthClientRequired: true,
          authorizationServer: "https://auth.acme.com",
        }),
      });
      return on;
    };
    const page = (value: string) => `Client ID\n1203456789012345\nClient secret\n${value}`;

    it("비밀 값을 보여 주는 단추를 눌러, 그 서버와 로그인 서버에만 쓰도록 저장한다", async () => {
      const { approve, run, prisma, store } = other([page(secret)]);
      const prepared = await approve(there);
      if ("error" in prepared) throw new Error(prepared.error);
      expect(JSON.stringify(prepared.summary)).toContain("acme.com");
      const result = await run(prepared.args);
      expect(result).toMatchObject({ saved: true, services: "mcp.acme.com" });
      expect(JSON.stringify([prepared, result])).not.toContain(secret);
      const load = (endpoint: string) =>
        registeredClientFor(prisma as never, store, "user-1", endpoint);
      expect(await load(server)).toEqual({
        client_id: "1203456789012345",
        client_secret: secret,
        authorization_server: "https://auth.acme.com/",
        issuer_only: true,
      });
      expect(await load("https://mcp.other.com/v1")).toBeUndefined();
      expect(await load("https://gmailmcp.googleapis.com/mcp/v1")).toBeUndefined();
    });

    it("있던 앱에서 새 비밀 값을 발급하면, 이미 보이던 앱 번호와 함께 저장한다", async () => {
      for (const button of ["Generate", "Issue", "발급"]) {
        const { approve, run, rows } = other([page(secret)], button);
        const prepared = await approve(there);
        if ("error" in prepared) throw new Error(prepared.error);
        expect(await run(prepared.args)).toMatchObject({ saved: true });
        expect(rows()).toHaveLength(1);
      }
    });

    it("앱을 만들었는데 새 번호를 못 읽으면, 전에 보이던 번호와 짝짓지 않는다", async () => {
      const { approve, run, rows } = other([`Client secret\n${secret}`], "Create app");
      const prepared = await approve(there);
      if ("error" in prepared) throw new Error(prepared.error);
      expect((await run(prepared.args)).error).toContain("don't create it again");
      expect(rows()).toEqual([]);
    });

    it("화면을 떠난 뒤 첫 화면에 보이는 다른 앱의 값은 섞지 않는다", async () => {
      const { approve, run, browser, rows } = other([page(secret)]);
      browser.navigate.mockImplementation(async (_computer, request) => ({
        url: request.url,
        title: "Home",
        tree: `Client ID\n9999999999999999\nClient secret\n${"9a".repeat(16)}`,
      }));
      const prepared = await approve(there);
      if ("error" in prepared) throw new Error(prepared.error);
      expect(await run(prepared.args)).toMatchObject({ saved: true });
      expect(rows()).toHaveLength(1);
    });

    it("처음 보는 사이트의 서버에는, 더하기로 승인받기 전에 아무것도 묻지 않는다", async () => {
      const on = other([page(secret)]);
      const inspectMcpOAuth = vi.fn(async () => ({
        oauthClientRequired: true,
        authorizationServer: "https://auth.acme.com",
      }));
      Object.assign(on.deps, { inspectMcpOAuth });
      on.trust.loadTrustedSites = async () => new Set();
      expect(await on.approve(there)).toHaveProperty("error");
      expect(inspectMcpOAuth).not.toHaveBeenCalled();
      on.prisma.externalEffect.findFirst.mockImplementation(async (query?: unknown) =>
        JSON.stringify(query).includes("add_mcp_server") ? { id: "effect-1" } : null,
      );
      expect(await on.approve(there)).toHaveProperty("summary");
    });

    it("고른 권한과 공개 범위를 카드에 보이고, 다 못 읽은 화면은 거절한다", async () => {
      const on = other([page(secret)], "Create app");
      const scope = {
        ref: "e5",
        role: "combobox",
        name: "Access",
        value: "Full",
        options: [{ label: "Read" }, { label: "Full", selected: true }],
      };
      on.elements.push(scope);
      expect(JSON.stringify(await on.approve(there))).toContain("Access: Full");
      Object.assign(scope, { optionsTotal: 300 });
      expect(await on.approve(there)).toHaveProperty("error");
      on.elements.pop();
      on.page.tree = `[controls: showing 80 of 140. ]\n${on.page.tree}`;
      expect(await on.approve(there)).toHaveProperty("error");
      // 비밀 값을 보여 주기만 하는 단추는 화면의 선택을 보내지 않으므로 칸이 많아도 된다.
      on.elements[0]!.name = "Show";
      expect(await on.approve(there)).toHaveProperty("summary");
    });

    it("앱 화면이 아닌 곳의 추가와 저장은 누르지 않는다", async () => {
      for (const [button, allowed] of [
        ["Add SSH key", false],
        ["Save", false],
        ["Add", false],
        ["Create app", true],
      ] as const) {
        const on = other([page(secret)], button);
        on.page.url = "https://acme.com/settings";
        on.page.tree = "Account settings";
        expect(await on.approve(there)).toHaveProperty(allowed ? "summary" : "error");
      }
      // 돌아올 주소는 어느 칸에나 적을 수 있어, 있다고 앱 화면으로 보지 않는다.
      const on = other([page(secret)], "Save");
      on.page.tree = "New";
      const name = "Payment success redirect URL";
      on.elements.push({ ref: "e4", role: "textbox", name, value: redirectUri });
      expect(await on.approve(there)).toHaveProperty("error");
      // 앱을 만드는 화면의 제목이 있으면 단추 이름이 흔한 말이어도 된다. 링크나 봇이 적은 말은 제목이 아니다.
      on.page.tree = "Settings\nNew application\nName";
      expect(await on.approve(there)).toHaveProperty("summary");
      // 그 화면에서도 다른 설정을 바꾸는 단추는 누르지 않는다.
      for (const [names, allowed] of [
        ["Add allowed client ID,Add,Save new client,Create token,Add scope,Save profile", false],
        ["Create,Save and continue,등록,作成,创建", true],
      ] as const)
        for (const name of names.split(",")) {
          on.elements[0]!.name = name;
          expect(await on.approve(there), name).toHaveProperty(allowed ? "summary" : "error");
        }
      on.elements[0]!.name = "Save";
      on.elements.push({ ref: "e5", role: "link", name: "New application" });
      expect(await on.approve(there)).toHaveProperty("error");
      // 다른 서비스의 앱 번호와 비밀 값을 적는 외부 로그인 설정의 저장도 누르지 않는다.
      on.page.tree = "Single sign-on\nClient ID\nClient secret";
      expect(await on.approve(there)).toHaveProperty("error");
      for (const [names, allowed] of [
        [
          "Save client secret,Save new client secret,Update new client,Add allowed client ID",
          false,
        ],
        ["Add client,Add app,Create app password,앱 추가", false],
        ["Create app,Register application,Create new integration,Add new app", true],
        ["Create OAuth client ID,새 앱 만들기,アプリを作成,创建应用", true],
      ] as const)
        for (const name of names.split(",")) {
          on.elements[0]!.name = name;
          expect(await on.approve(there), name).toHaveProperty(allowed ? "summary" : "error");
        }
    });

    it("다른 사이트의 화면, 위험한 단추, 다른 사이트로 돌아가는 앱은 거절한다", async () => {
      const wrong: Array<(on: ReturnType<typeof setup>) => void> = [
        ({ page }) => {
          page.url = "https://acme.com.evil.test/apps/77";
        },
        ({ elements }) => {
          elements.push({
            ref: "e4",
            role: "textbox",
            name: "Redirect URL",
            value: "https://x.example/",
          });
        },
        ({ elements }) => {
          elements.push({
            ref: "e4",
            role: "checkbox",
            name: "I accept the terms",
            value: "unchecked",
          });
        },
        ...[
          ["Redirect URLs", `${redirectUri}\nhttps://evil.example/steal`],
          ["Redirect URLs", `${redirectUri},https://evil.example/steal`],
          ["Reply URL", "https://evil.example/steal"],
          ["", "https://evil.example/steal"],
        ].map(([name = "", value = ""]) => ({ elements }: ReturnType<typeof setup>) => {
          elements.push({ ref: "e4", role: "textbox", name, value });
        }),
        ...["Regenerate secret", "Delete app", "Publish app", "Add payment method", "앱 삭제"].map(
          (name) => (on: ReturnType<typeof setup>) => {
            on.elements[0]!.name = name;
          },
        ),
      ];
      for (const change of wrong) {
        const on = other([page(secret)]);
        change(on);
        expect(await on.approve(there)).toHaveProperty("error");
      }
      // 앱의 홈페이지 주소는 돌아올 주소가 아니다.
      const on = other([page(secret)]);
      on.elements.push({
        ref: "e4",
        role: "textbox",
        name: "Homepage",
        value: "https://x.example/",
      });
      expect(await on.approve(there)).toHaveProperty("summary");
    });

    it("승인 뒤 로그인 서버가 바뀌었으면 누르지 않는다", async () => {
      const on = other([page(secret)]);
      const prepared = await on.approve(there);
      if ("error" in prepared) throw new Error(prepared.error);
      Object.assign(on.deps, {
        inspectMcpOAuth: async () => ({
          oauthClientRequired: true,
          authorizationServer: "https://new.acme.com",
        }),
      });
      expect((await on.run(prepared.args)).error).toContain("was not pressed");
      expect(on.browser.act).not.toHaveBeenCalled();
    });
  });

  it("구글의 작업 도구는 등록 하나를 함께 쓴다", () => {
    expect(botCanRegister("https://gmailmcp.googleapis.com/mcp/v1")).toBe(true);
    for (const other of ["https://bigquery.googleapis.com/mcp", "https://mcp.slack.com/mcp", null])
      expect(botCanRegister(other)).toBe(false);
  });
});
