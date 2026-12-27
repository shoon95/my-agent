import type { ComputerRef } from "@rakazo/adapter-kit";
import { toolAllowsStandingApproval, toolAsksInEveryMode } from "@rakazo/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computerTools } from "../../runs/tools/run-tools-computer.js";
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
  const ctx = {
    deps: {
      prisma: Object.assign(db.prisma, {
        taughtSkill: { findFirst: async () => null },
        computer: { findUnique: async () => null },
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
    secrets,
    state: {
      reply: { pendingProgress: "", redactor: { finish: () => "" } },
      screen: {
        unchangedVisualStreak: { count: 0 },
        turn: { controlFence: undefined, mustLook: false },
        keyShown: undefined as boolean | undefined,
      },
    },
  };
  const run = async (args: Record<string, unknown>) =>
    newKeyTools[SAVE_NEW_KEY]!(
      ctx as never,
      { name: SAVE_NEW_KEY, args, finish: async (result: unknown) => result } as never,
    ) as Promise<Record<string, unknown>>;
  const approve = async () => {
    const prepared = await prepareNewKey(ctx as never, input);
    if ("error" in prepared) throw new Error(prepared.error);
    return prepared;
  };
  return { browser, ctx, db, elements, run, approve, secrets };
}

describe("save_new_key", () => {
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
      "Permissions: 읽기만, 30일 뒤 만료",
      "Selected on the page: Read",
      "Used only at api.example.test",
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
    vi.useFakeTimers();
    const { approve, run } = setup(["Working", `Copy ${key}`]);
    const { args } = await approve();
    const result = run(args);
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ saved: true });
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
});
