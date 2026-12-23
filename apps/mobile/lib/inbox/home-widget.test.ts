import { readFileSync } from "node:fs";
import type { PendingApproval, RpcOutput } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setSelectedSpace } from "../api/api";
import { loadApiBase } from "../api/api-server";
import { jsonResponse } from "../api/api-test-helpers";
import { clearSessionToken, registerSessionDiskCache, restoreSessionToken } from "../api/session";
import { clearQueries, queryClient } from "../query/query";
import { startHomeWidget, widgetWork } from "./home-widget";

/** 위젯 파일. 네이티브처럼 `show`가 만들고, 없으면 `setWork`는 아무 일도 하지 않는다. */
const phone = vi.hoisted(() => ({
  placed: true,
  file: null as null | { titles: boolean; work?: ReturnType<typeof widgetWork> },
  lock: "off",
  leave: () => {},
}));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "RakazoHomeWidget"
      ? {
          placed: async () => phone.placed,
          show: async (titles: boolean) => {
            phone.file = { ...phone.file, titles };
          },
          setWork: async (work: string) => {
            if (phone.file) phone.file.work = JSON.parse(work);
          },
          clear: async () => {
            phone.file = null;
          },
        }
      : null,
}));
vi.mock("../lock/app-lock", () => ({ getAppLock: () => ({ state: phone.lock }) }));
vi.mock("../platform/app-foreground", () => ({
  subscribeAppState: (listener: () => void) => {
    phone.leave = listener;
    return () => {
      phone.leave = () => {};
    };
  },
}));
vi.mock("../notifications/live-notifications", () => ({
  resumeLiveNotifications: vi.fn(async () => undefined),
  stopLiveNotifications: vi.fn(async () => undefined),
}));
vi.mock("../api/network-cache", () => ({ clearNetworkCache: vi.fn() }));
vi.mock("../settings/ai-consent", () => ({
  promptAiConsent: vi.fn(),
  promptPageRevisionConsent: vi.fn(),
}));

type Waiting = RpcOutput<"runs/approvals">["waiting"];
const bot = (id: string, over: object = {}) =>
  ({
    id,
    spaceId: "space-1",
    pinned: false,
    status: "idle",
    updatedAt: "2026-12-24T00:00:00.000Z",
    ...over,
  }) as RpcOutput<"bots/list">[number];
const card = (runId: string, botId: string, chat: PendingApproval["chat"] = { kind: "bot" }) =>
  ({ bot: { id: botId }, chat, message: { id: `message-${runId}`, runId } }) as Waiting["cards"][0];
const link = (botId: string) => `thread?spaceId=space-1&botId=${botId}&widget=1`;

describe("위젯에 보낼 것", () => {
  it("승인과 기다리는 봇을 한 번씩만 세고, 폰이 읽는 모양으로 보낸다", () => {
    const fixture = "../../modules/rakazo-home-widget/android/src/test/resources/work.json";
    const waiting = { cards: [card("run-1", "coder")], more: 2 };
    const bots = [
      bot("coder", { status: "waiting_input", updatedAt: "2026-12-24T09:00:00.000Z" }),
      bot("planner", { status: "running", threadStatus: "waiting_takeover", pinned: true }),
    ];
    expect(widgetWork(waiting, bots, 1766534400000)).toEqual(
      JSON.parse(readFileSync(new URL(fixture, import.meta.url), "utf8")),
    );
  });

  it("다른 대화의 승인은 봇의 대화에서 기다리는 것과 따로 센다", () => {
    const cards = [
      card("run-1", "coder", { kind: "bot", sideThreadId: "side" }),
      card("run-2", "coder", { kind: "group", groupId: "group", name: "Team" }),
    ];
    const { waiting } = widgetWork(
      { cards, more: 0 },
      [bot("coder", { status: "waiting_input" })],
      0,
    );
    expect(waiting).toEqual(["run-1", "run-2", "bot:coder"]);
  });

  it("승인이 없으면 기다리는 봇을, 기다리는 것이 없으면 말 걸 봇만 연다", () => {
    const none = { cards: [], more: 0 };
    const idle = bot("idle");
    const recent = bot("recent", { updatedAt: "2026-12-24T09:00:00.000Z" });
    const asking = bot("asking", { status: "waiting_input" });
    expect(widgetWork(none, [idle, asking, recent], 0)).toMatchObject({
      open: link("asking"),
      talk: link("recent"),
    });
    expect(widgetWork(none, [idle, recent], 0)).toMatchObject({ open: null, waiting: [] });
    expect(widgetWork(none, [], 0)).toMatchObject({ open: null, talk: null });
  });
});

describe("위젯 고치기", () => {
  const server = vi.fn<(procedure: string) => Promise<unknown>>();
  const answers: Record<string, unknown> = {
    "bots/list": [bot("coder", { status: "waiting_input" })],
    "runs/approvals": {
      waiting: { cards: [], more: 0 },
      expired: { cards: [], more: 0 },
    },
  };
  registerSessionDiskCache(clearQueries);

  beforeEach(async () => {
    Object.assign(phone, { placed: true, file: null, lock: "off" });
    server.mockReset().mockImplementation(async (procedure) => answers[procedure]);
    vi.stubGlobal("fetch", async (url: string) =>
      jsonResponse({ json: await server(String(url).split("/rpc/")[1]!) }),
    );
    setSelectedSpace("space-1");
    await restoreSessionToken("session");
    await loadApiBase();
    queryClient.clear();
  });

  async function start() {
    const stop = startHomeWidget();
    await vi.waitFor(() => expect(phone.file?.work?.waiting).toEqual(["bot:coder"]));
    return stop;
  }

  it("위젯이 홈 화면에 없으면 서버에 묻지 않는다", async () => {
    phone.placed = false;
    const stop = startHomeWidget();
    await vi.waitFor(() => expect(phone.file).toEqual({ titles: true }));
    await flush();
    expect(server).not.toHaveBeenCalled();
    stop();
  });

  it.each(["locked", "unlocking", "open"])(
    "앱 잠금이 켜져 있으면(%s) 제목을 가린다",
    async (lock) => {
      phone.lock = lock;
      (await start())();
      expect(phone.file?.titles).toBe(false);
    },
  );

  it("앱을 나갈 때 그사이 끝난 일을 뺀다", async () => {
    const stop = await start();
    server.mockImplementation(async (procedure) =>
      procedure === "bots/list" ? [bot("coder")] : answers[procedure],
    );
    phone.leave();
    await vi.waitFor(() => expect(phone.file?.work?.waiting).toEqual([]));
    stop();
  });

  it("로그아웃하면 바로 지우고, 앱을 다시 열어도 되살리지 않는다", async () => {
    const stop = await start();
    const signedOut = clearSessionToken();
    expect(phone.file).toBeNull();
    await signedOut;
    phone.leave();
    await flush();
    expect(phone.file).toBeNull();
    stop();
  });

  it("다른 계정으로 바꾸면 바로 지우고, 늦게 온 앞 계정의 답은 버린다", async () => {
    const stop = await start();
    const late = deferred<void>();
    server.mockImplementation(async (procedure) => {
      await late.promise;
      return answers[procedure];
    });
    phone.leave();
    await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(4));
    stop();
    const signedIn = restoreSessionToken("other");
    expect(phone.file).toBeNull();
    await signedIn;
    server.mockImplementation(async (procedure) =>
      procedure === "bots/list" ? [bot("writer")] : answers[procedure],
    );
    const stopOther = startHomeWidget();
    await vi.waitFor(() => expect(phone.file?.work?.talk).toBe(link("writer")));
    late.resolve();
    await flush();
    expect(phone.file?.work).toMatchObject({ waiting: [], talk: link("writer") });
    stopOther();
  });

  it("공간을 바꾸면 전 공간의 수를 지우고 새로 센다", async () => {
    const stop = await start();
    server.mockImplementation(async (procedure) =>
      procedure === "bots/list" ? [bot("writer", { spaceId: "space-2" })] : answers[procedure],
    );
    setSelectedSpace("space-2");
    expect(phone.file).toBeNull();
    await vi.waitFor(() =>
      expect(phone.file?.work).toMatchObject({ spaceId: "space-2", waiting: [] }),
    );
    stop();
  });
});
