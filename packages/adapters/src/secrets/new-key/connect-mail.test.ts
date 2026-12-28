import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolAllowsStandingApproval, toolAsksInEveryMode } from "@rakazo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectBuiltinToolsForRun } from "../../runs/tools/run-tool-selection.js";
import { connectMailTools, prepareMailConnection } from "./connect-mail.js";
import { CONNECT_MAIL } from "./connect-mail.tool-definition.js";

const site = "https://nid.naver.com";
const password = "A1B2C3D4E5F6";
const mail = "example12345@naver.com";
const input = { ref: "e2", mail };

let folder: string;
let server: Server;
let asked: Record<string, unknown>[];
let afterConnect: () => void;
let answers: Record<string, { status: number; body: object }>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], shouldAdvanceTime: true });
  vi.setTimerTickMode("nextTimerAsync");
  folder = mkdtempSync(join(tmpdir(), "mail-"));
  asked = [];
  afterConnect = () => {};
  answers = {
    status: { status: 200, body: { connected: false, checks: true } },
    connect: { status: 200, body: { connected: true, checks: true, mail } },
  };
  server = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const body = JSON.parse(text) as { action: string };
    asked.push({ path: req.url, ...body });
    const answer = answers[body.action]!;
    if (body.action === "connect") afterConnect();
    res.writeHead(answer.status).end(JSON.stringify(answer.body));
  });
  await new Promise<void>((done) => server.listen(join(folder, "s.sock"), done));
});
afterEach(() => {
  vi.useRealTimers();
  server.close();
  rmSync(folder, { recursive: true, force: true });
});

function setup({ shown = `비밀번호 ${password}`, origin = site } = {}) {
  const url = `${origin}/user2/help/appPassword`;
  const elements = [
    { ref: "e1", role: "textbox", name: "이름", value: "모아 비서" },
    { ref: "e2", role: "button", name: "생성하기" },
  ];
  let text = "애플리케이션 비밀번호";
  const page = () => ({ url, title: "", tree: text, elements });
  const browser = {
    snapshot: vi.fn(async () => page()),
    act: vi.fn(async () => {
      text = shown;
      return { ok: true, completed: 1, ...page() };
    }),
    navigate: vi.fn(async (_computer: unknown, request: { url: string }) => {
      text = "";
      return { url: request.url, title: "" };
    }),
  };
  const secrets: string[] = [];
  const ctx = {
    deps: {
      personalAssistantSocket: join(folder, "s.sock"),
      prisma: {
        taughtSkill: { findFirst: async () => null },
        computer: { findUnique: async () => ({ controlHolder: null, controlFence: 0 }) },
        $executeRaw: async () => 1,
      },
    },
    run: { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1" },
    bot: { id: "bot-1" },
    context: { signal: new AbortController().signal },
    computer: {
      stored: { id: "c1", scope: "dedicated" },
      checkpoint: { markDirty: () => {} },
      get: async () => ({ id: "c1", botId: "b1", kind: "fake", providerRef: "c1" }),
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
  const prepare = (args: Record<string, unknown> = input) =>
    prepareMailConnection(ctx as never, args);
  const approve = async () => {
    const prepared = await prepare();
    if ("error" in prepared) throw new Error(prepared.error);
    return prepared;
  };
  const run = (args: Record<string, unknown>) =>
    connectMailTools[CONNECT_MAIL]!(
      ctx as never,
      { name: CONNECT_MAIL, args, finish: async (result: unknown) => result } as never,
    ) as Promise<Record<string, unknown>>;
  return { browser, secrets, prepare, approve, run };
}
const cardWords = (summary: { title: unknown; lines: unknown[] }) =>
  [summary.title, ...summary.lines].map((line) =>
    typeof line === "string" ? line : (line as { text: string }).text,
  );

describe("connect_mail", () => {
  it("개인 비서가 있고 주인이 직접 쓴 1:1 대화에서만 준다", () => {
    const offered = (options: object) =>
      selectBuiltinToolsForRun({
        graphicalToolsAllowed: true,
        groupId: null,
        trigger: "user",
        semanticMemoryEnabled: false,
        messagingChannelRun: false,
        ...options,
      }).some(({ name }) => name === CONNECT_MAIL);
    // 내 비서가 아닌 봇도 된다.
    expect(offered({ mailConnection: true, mailAttachments: false })).toBe(true);
    expect(offered({})).toBe(false);
    expect(offered({ mailConnection: true, voiceCall: true })).toBe(false);
    expect(offered({ mailConnection: true, pageBrowserAllowed: false })).toBe(false);
    expect(toolAsksInEveryMode(CONNECT_MAIL)).toBe(true);
    expect(toolAllowsStandingApproval(CONNECT_MAIL)).toBe(false);
  });

  it("카드에 무엇을 하는지 보이고, 승인하면 비밀번호를 봇에게 보이지 않고 연결한다", async () => {
    const { approve, run, browser, secrets } = setup();
    const { args, summary } = await approve();
    expect(cardWords(summary)).toEqual([
      `Connect ${mail}?`,
      "Reads received and sent mail. Never sends, changes or deletes it.",
      "Creates an app password on nid.naver.com for this connection. Nobody sees it, and the server keeps it encrypted.",
      "Checks new mail four times a day and tells you what matters.",
      "Button to press: 생성하기",
    ]);
    expect(browser.act).not.toHaveBeenCalled();
    const result = await run(args);
    expect(result).toEqual({ connected: true, mail, checksNewMail: true });
    expect(asked.at(-1)).toEqual({
      path: "/mail",
      account: "user-1",
      run: "run-1",
      action: "connect",
      mail,
      password,
      startChecks: false,
    });
    expect(JSON.stringify([result, args])).not.toContain(password);
    expect(secrets).toContain(password);
    expect(browser.navigate).toHaveBeenCalledOnce();
  });

  it("꺼 둔 자동 확인은 카드에 적고 나서 켠다", async () => {
    answers.status!.body = { connected: false, checks: false };
    const { approve, run } = setup();
    const { args, summary } = await approve();
    expect(cardWords(summary)).toContain(
      "Turns your assistant's own suggestions back on. They are off now.",
    );
    await run(args);
    expect(asked.at(-1)).toMatchObject({ action: "connect", startChecks: true });
  });

  it("비밀번호처럼 생긴 아이디가 새로 보여도 헷갈리지 않는다", async () => {
    const { approve, run } = setup({ shown: `example12345 님의 비밀번호 ${password}` });
    const { args } = await approve();
    expect(await run(args)).toMatchObject({ connected: true });
    expect(asked.at(-1)).toMatchObject({ password });
  });

  it("쓸 수 없는 비밀번호를 만들지 않는다: 이미 연결됨, 비서가 답하지 않음, 다른 사이트, 다른 메일", async () => {
    const other = setup({ origin: "https://nid.naver.com.example.test" });
    expect(await other.prepare()).toEqual({ error: expect.stringContaining(site) });
    const { prepare, approve, run, browser } = setup();
    expect(await prepare({ ...input, mail: "a@example.com" })).toHaveProperty("error");
    const { args } = await approve();
    answers.status!.body = { connected: true, checks: true, mail };
    expect(await prepare()).toEqual({ error: expect.stringContaining("already connected") });
    // 카드를 보는 동안 사용자가 다른 곳에서 연결했다.
    expect(await run(args)).toEqual({ error: expect.stringContaining("already connected") });
    answers.status = { status: 403, body: {} };
    expect(await prepare()).toEqual({ error: expect.stringContaining("could not be reached") });
    expect(browser.act).not.toHaveBeenCalled();
  });

  it("메일 서버가 거절하면 까닭을 알리고 비밀번호는 넘기지 않는다", async () => {
    const problem = "네이버의 IMAP 설정과 앱 비밀번호를 확인해 주세요.";
    answers.connect = { status: 422, body: { problem } };
    const { approve, run } = setup();
    const { args } = await approve();
    const result = await run(args);
    expect(result).toMatchObject({ problem, error: expect.stringContaining("Delete the unused") });
    expect(JSON.stringify(result)).not.toContain(password);
  });

  it("답을 못 받으면 다시 물어보고, 쓰는 중일지 모를 비밀번호를 지우라고 하지 않는다", async () => {
    const { prepare, approve, run } = setup();
    const { args } = await approve();
    answers.connect = { status: 500, body: {} };
    const unsure = await run(args);
    expect(unsure).toEqual({ error: expect.stringContaining("Do not delete the app password") });
    // 그사이 다른 메일이 연결됐다.
    const link = (address: string) => () => {
      answers.status!.body = { connected: true, checks: true, mail: address };
    };
    afterConnect = link("other@naver.com");
    expect(await run(args)).toEqual(unsure);
    // 안내대로 다시 불러도 요청한 메일이 연결됐다고 하지 않는다.
    const another = { error: expect.stringContaining("A different mail address is connected") };
    expect(await prepare()).toEqual(another);
    expect(JSON.stringify(await prepare())).not.toContain("other@");
    expect(await run(args)).toEqual(another);
    // 저장한 뒤에 응답만 끊겼다.
    answers.status!.body = { connected: false, checks: true };
    afterConnect = link(mail);
    expect(await run(args)).toMatchObject({ connected: true, mail });
  });

  it("확인하는 동안 연결이 끊겼으면 연결했다고 하지 않는다", async () => {
    answers.connect!.body = { connected: false, checks: true };
    const { approve, run } = setup();
    const { args } = await approve();
    expect(await run(args)).toEqual({ error: expect.stringContaining("Do not connect it again") });
  });

  it("이미 연결했지만 자동 확인을 껐으면 확인하고 있다고 하지 않는다", async () => {
    answers.status!.body = { connected: true, checks: false, mail };
    expect(await setup().prepare()).toEqual({ error: expect.stringContaining("is not checked") });
  });
});
