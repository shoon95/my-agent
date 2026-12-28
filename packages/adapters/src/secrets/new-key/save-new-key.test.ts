import type { ComputerRef } from "@rakazo/adapter-kit";
import { toolAllowsStandingApproval, toolAsksInEveryMode } from "@rakazo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectBuiltinToolsForRun } from "../../runs/tools/run-tool-selection.js";
import { computerTools, pageBrowserTool } from "../../runs/tools/run-tools-computer.js";
import { secretTools } from "../../runs/tools/run-tools-secrets.js";
import { fakeDatabase } from "../bot-secrets.test-support.js";
import { EncryptedSecretStore } from "../secrets.js";
import { SAVE_NEW_KEY } from "./new-key.tool-definition.js";
import { newKeyTools, prepareNewKey } from "./save-new-key.js";

const site = "https://console.example.test";
const key = `sk-live_${"a1B2".repeat(6)}`;
const computer: ComputerRef = { id: "c1", botId: "b1", kind: "fake", providerRef: "c1" };
const credential = {
  name: "example-api",
  origin: "https://api.example.test",
  auth: { type: "bearer" },
};
const input = { ref: "e2", credential, permissions: "읽기만, 30일 뒤 만료" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(shown: string[] = [`Copy it now ${key}`]) {
  const elements = [
    { ref: "e1", role: "checkbox", name: "Read", value: "checked" },
    { ref: "e2", role: "button", name: "Create" },
  ];
  const page = (text: string) => ({ url: `${site}/keys`, title: "Keys", tree: text, elements });
  const later = [...shown];
  let text = "Keys";
  const browser = {
    snapshot: vi.fn(async () => {
      // 누른 뒤에는 읽을 때마다 다음 화면이 나온다.
      if (text !== "Keys") text = later.shift() ?? text;
      return page(text);
    }),
    act: vi.fn(async (): Promise<Record<string, unknown>> => {
      text = later.shift() ?? "Working";
      return { ok: true, completed: 1, ...page(text) };
    }),
    navigate: vi.fn(async (_computer: unknown, request: { url: string }) => {
      text = "Home";
      return { url: request.url, title: "Home" };
    }),
  };
  const db = fakeDatabase();
  const secrets: string[] = [];
  // 실행이 끝나도 남는 컴퓨터 기록.
  const row = { newKeyPages: {} as Record<string, string> };
  const ctx = {
    deps: {
      prisma: Object.assign(db.prisma, {
        taughtSkill: { findFirst: async () => null },
        computer: {
          findUnique: async () => ({ ...row, controlHolder: null, controlFence: 0 }),
        },
        $executeRaw: async (_sql: unknown, ...values: string[]) => {
          if (values.length === 3) row.newKeyPages["bot-1"] = values[1]!;
          else delete row.newKeyPages["bot-1"];
          return 1;
        },
      }),
      secretStore: new EncryptedSecretStore("test-key".repeat(8)),
    },
    run: { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1" },
    bot: { id: "bot-1" },
    context: { signal: new AbortController().signal },
    computer: {
      stored: { id: "c1", scope: "dedicated" },
      checkpoint: { markDirty: () => {} },
      get: async () => computer,
    },
    providers: { browser },
    tools: { builtins: [] },
    secrets,
    state: {
      reply: { pendingProgress: "", redactor: { finish: () => "" } },
      screen: {
        unchangedVisualStreak: { count: 0 },
        turn: { controlFence: undefined, mustLook: false },
        keyPage: undefined as string | null | undefined,
      },
    },
  };
  const run = async (args: Record<string, unknown>) => {
    const result = newKeyTools[SAVE_NEW_KEY]!(
      ctx as never,
      { name: SAVE_NEW_KEY, args, finish: async (result: unknown) => result } as never,
    ) as Promise<Record<string, unknown>>;
    await vi.runAllTimersAsync();
    return result;
  };
  const approve = async () => {
    const prepared = await prepareNewKey(ctx as never, input);
    if ("error" in prepared) throw new Error(prepared.error);
    return prepared;
  };
  return { browser, ctx, db, elements, row, run, approve, secrets };
}

describe("save_new_key", () => {
  it("만들 수 있는 값은 까닭 없이 사용자에게 묻지 않고, 사이트 로그인은 그대로 묻는다", async () => {
    const { ctx } = setup();
    const ask = async (args: object, offered = [{ name: SAVE_NEW_KEY }]) => {
      const stop = new Error("asked");
      // 물어도 되면 저장된 값을 찾아본 뒤 다음 단계로 간다.
      const secret = { findFirst: () => Promise.reject(stop) };
      Object.assign(ctx.deps.prisma, { secret });
      const call = {
        name: "request_secret",
        args,
        finish: async (result: unknown) => result,
      };
      return Promise.resolve(
        secretTools.request_secret!({ ...ctx, tools: { offered } } as never, call as never),
      ).catch((error: unknown) => (error === stop ? "asked" : Promise.reject(error)));
    };
    const password = { name: "naver-app-password", auth: { type: "command" } };
    const refused = { error: expect.stringContaining("yours to make") };
    expect(await ask({ credential })).toEqual(refused);
    expect(await ask({ credential: password })).toEqual(refused);
    expect(await ask({ credential: password, only_user_has: " " })).toEqual(refused);
    expect(await ask({ credential: password, only_user_has: "집 와이파이" })).toBe("asked");
    // 직접 만들 도구가 없는 실행에서는 예전처럼 묻는다.
    expect(await ask({ credential: password }, [])).toBe("asked");
  });

  it("주인이 직접 쓴 대화에서만 쓸 수 있다", () => {
    const offered = (trigger: string, extra: object = {}) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: true,
        groupId: null,
        trigger,
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
        ...extra,
      }).some(({ name }) => name === SAVE_NEW_KEY);
    expect(offered("user")).toBe(true);
    expect(offered("user", { groupId: "g" })).toBe(false);
    expect(offered("user", { messagingChannelRun: true })).toBe(false);
    for (const trigger of ["routine", "webhook", "peer"]) expect(offered(trigger)).toBe(false);
  });

  it("셸에서 같은 이름으로 보일 키가 있으면 누르기 전에 알린다", async () => {
    const { ctx, approve, browser } = setup();
    const command = { ...credential, origin: undefined, auth: { type: "command" } };
    vi.spyOn(ctx.deps.prisma.vaultCredential, "findMany").mockResolvedValue([
      { name: "example_api", auth: { type: "command" } },
    ] as never);
    const prepared = await prepareNewKey(ctx as never, { ...input, credential: command });
    expect(prepared).toEqual({ error: expect.stringContaining("same variable") });
    expect(browser.snapshot).not.toHaveBeenCalled();
    await approve();
  });

  it("어떤 승인 설정에서도 매번 묻고 카드에 사이트와 권한을 보인다", async () => {
    expect(toolAsksInEveryMode(SAVE_NEW_KEY)).toBe(true);
    expect(toolAllowsStandingApproval(SAVE_NEW_KEY)).toBe(false);
    const { approve, browser } = setup();
    const { summary } = await approve();
    const words = [summary.title, ...summary.lines].map((line) =>
      typeof line === "string" ? line : line.text,
    );
    expect(words).toEqual([
      "Create a key on console.example.test and save it as example-api?",
      "Used only at api.example.test",
      "Button to press: Create",
      "Permissions: 읽기만, 30일 뒤 만료",
      "Selected on the page: Read",
    ]);
    expect(browser.act).not.toHaveBeenCalled();
  });

  it("새 키를 저장하고 화면을 떠나며 값은 돌려주지 않는다", async () => {
    const { approve, run, db, browser, secrets } = setup();
    const { args } = await approve();
    const result = await run(args);
    expect(result).toMatchObject({ saved: true, name: "example-api" });
    expect(JSON.stringify([result, args])).not.toContain(key);
    expect(secrets).toContain(key);
    expect(db.rows()).toHaveLength(1);
    expect(JSON.stringify(db.rows())).not.toContain(key);
    expect(browser.navigate.mock.calls[0]![1].url).toBe(`${site}/`);
  });

  it("늦게 나타난 키도 읽는다", async () => {
    const { approve, run } = setup(["Working", `Copy ${key}`]);
    const { args } = await approve();
    expect(await run(args)).toMatchObject({ saved: true });
  });

  it("ID가 먼저 보이고 10초쯤 뒤 키가 나와도 ID를 키로 저장하지 않는다", async () => {
    const id = `id_${"9z8Y".repeat(6)}`;
    const { approve, run, db } = setup([...Array(13).fill(id), `${id} ${key}`]);
    const { args } = await approve();
    expect((await run(args)).error).toContain("nothing was saved");
    expect(db.rows()).toEqual([]);
  });

  it("ID가 키보다 먼저 보여도 ID를 키로 저장하지 않는다", async () => {
    const id = `id_${"9z8Y".repeat(6)}`;
    const { approve, run, db } = setup([id, `${id} ${key}`]);
    const { args } = await approve();
    expect((await run(args)).error).toContain("nothing was saved");
    expect(db.rows()).toEqual([]);
  });

  it.each([
    ["예외", () => Promise.reject(new Error("no answer"))],
    ["계속 불러오는 중", async () => ({ url: `${site}/keys`, title: "", tree: "", loading: true })],
    ["오류 결과", async () => ({ url: "", title: "", error: "x", fallback: "computer_act" })],
  ])("ID만 본 뒤 화면을 더 읽지 못하면(%s) 저장하지 않는다", async (_name, fail) => {
    const { approve, run, db, browser } = setup([`id_${"9z8Y".repeat(6)}`]);
    const { args } = await approve();
    const act = browser.act.getMockImplementation()!;
    browser.act.mockImplementation(async () => {
      browser.snapshot.mockImplementation(fail as never);
      return act();
    });
    expect((await run(args)).error).toContain("nothing was saved");
    expect(db.rows()).toEqual([]);
  });

  it("오래 불러오다 끝났다고만 하면, 먼저 보인 ID를 키로 저장하지 않는다", async () => {
    const { approve, run, db, browser } = setup([`id_${"9z8Y".repeat(6)}`]);
    const { args } = await approve();
    const act = browser.act.getMockImplementation()!;
    browser.act.mockImplementation(async () => {
      const pressedAt = Date.now();
      const read = browser.snapshot.getMockImplementation()!;
      // 도우미가 10초 동안 답이 없는 요청을 더 기다리지 않는 것과 같다.
      browser.snapshot.mockImplementation(async () => ({
        ...(await read()),
        loading: Date.now() - pressedAt < 10_000,
      }));
      return { ...(await act()), loading: true };
    });
    expect((await run(args)).error).toContain("nothing was saved");
    expect(db.rows()).toEqual([]);
  });

  it("누르기 전에 잠그고, 잠그지 못하면 누르지 않는다", async () => {
    const { approve, run, browser, row } = setup();
    const { args } = await approve();
    const act = browser.act.getMockImplementation()!;
    browser.act.mockImplementation(async () => {
      expect(row.newKeyPages["bot-1"]).toBe(`${site}/keys`);
      return act();
    });
    expect(await run(args)).toMatchObject({ saved: true });
    expect(row.newKeyPages).toEqual({});

    const again = setup();
    const { args: next } = await again.approve();
    vi.spyOn(again.ctx.deps.prisma, "$executeRaw").mockRejectedValue(new Error("database is down"));
    await expect(
      newKeyTools[SAVE_NEW_KEY]!(
        again.ctx as never,
        { name: SAVE_NEW_KEY, args: next, finish: async (result: unknown) => result } as never,
      ),
    ).rejects.toThrow("database is down");
    expect(again.browser.act).not.toHaveBeenCalled();
  });

  it("값이 둘이면 저장하지 않고, 둘 다 가린다", async () => {
    const other = `id_${"9z8Y".repeat(6)}`;
    const { approve, run, db, secrets, browser } = setup([`${other} ${key}`]);
    const { args } = await approve();
    const result = await run(args);
    expect(result.error).toContain("nothing was saved");
    expect(JSON.stringify(result)).not.toContain(key);
    expect(secrets).toEqual(expect.arrayContaining([key, other]));
    expect(db.rows()).toEqual([]);
    expect(browser.navigate).toHaveBeenCalledOnce();
  });

  it("승인 뒤 고른 권한이 바뀌었으면 누르지 않는다", async () => {
    const { approve, run, browser, elements } = setup();
    const { args } = await approve();
    elements.push({ ref: "e3", role: "checkbox", name: "Delete", value: "checked" });
    expect((await run(args)).error).toContain("nothing was pressed");
    expect(browser.act).not.toHaveBeenCalled();
  });

  it("브라우저 오류의 글자를 넘기지 않고, 화면을 못 떠나면 봇이 보지 못하게 막는다", async () => {
    const { approve, run, browser, ctx } = setup();
    const { args } = await approve();
    browser.act.mockRejectedValue(new Error(`page said ${key}`));
    browser.navigate.mockRejectedValue(new Error("no answer"));
    expect(JSON.stringify(await run(args))).not.toContain(key);
    const look = await computerTools.computer_observe!(
      ctx as never,
      { name: "computer_observe", finish: async (result: unknown) => result } as never,
    );
    expect(look).toEqual({ error: expect.stringContaining("may still be on the screen") });
  });

  it("다음 실행도 막고, 같은 화면이나 #만 바꾼 주소로는 풀리지 않는다", async () => {
    const { browser, ctx, row } = setup();
    row.newKeyPages["bot-1"] = `${site}/keys`;
    const go = (url: string) =>
      pageBrowserTool(
        ctx as never,
        {
          name: "browser_navigate",
          args: { url },
          finish: async (result: unknown) => result,
        } as never,
      );
    for (const url of [`${site}/keys#top`, `${site}/keys?again=1`, `${site}/#home`])
      expect(JSON.stringify(await go(url))).toContain("may still be on the screen");
    expect(browser.navigate).not.toHaveBeenCalled();
    // 다른 주소를 열었는데 키 화면으로 되돌아오면 내용을 넘기지 않는다.
    browser.navigate.mockResolvedValueOnce({ url: `${site}/keys`, title: `Key ${key}` });
    expect(JSON.stringify(await go(`${site}/home`))).not.toContain(key);
    expect(row.newKeyPages["bot-1"]).toBe(`${site}/keys`);
    expect(JSON.stringify(await go(`${site}/home`))).toContain("Home");
    // 내려받기를 맡기면 도우미가 옛 화면을 성공으로 돌려줄 수 있다.
    for (const [, request] of browser.navigate.mock.calls)
      expect(request).toMatchObject({ downloads: undefined });
    expect(row.newKeyPages).toEqual({});
  });

  it("앱의 비밀 값을 가리지 않고 보여 주는 화면을 열어도 봇에게는 가린다", async () => {
    const { browser, ctx } = setup();
    Object.assign(ctx, { tools: { builtins: [{ name: "save_app_registration" }] } });
    const secret = "f3a9c1d27b8e4f60a1b2c3d4e5f60718";
    browser.navigate.mockResolvedValueOnce({
      url: `${site}/apps/1`,
      title: "App",
      ...{ tree: `Client ID\n1203456789012345\nClient secret\n${secret}` },
    });
    const result = await pageBrowserTool(
      ctx as never,
      {
        name: "browser_navigate",
        args: { url: `${site}/apps/1` },
        finish: async (value: unknown) => value,
      } as never,
    );
    expect(JSON.stringify(result)).toContain("1203456789012345");
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
