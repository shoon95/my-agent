import { readFileSync } from "node:fs";
import type { PendingApproval, RpcOutput } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryObserver } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setSelectedSpace } from "../api/api";
import { loadApiBase } from "../api/api-server";
import { jsonResponse, rpcErrorResponse } from "../api/api-test-helpers";
import { clearSessionToken, registerSessionDiskCache, restoreSessionToken } from "../api/session";
import { loadAppLock, setAppLock } from "../lock/app-lock";
import {
  clearQueries,
  queryClient,
  refreshRpcQueries,
  refreshRpcQueriesAfterInFlight,
  removeSpaceQueries,
  rpcQuery,
} from "../query/query";
import { startHomeWidget, widgetWork } from "./home-widget";

/** 위젯 파일. 네이티브처럼 `show`가 만들고, 없으면 `setWork`는 아무 일도 하지 않는다. */
const phone = vi.hoisted(() => ({
  placed: true,
  file: null as null | { titles: boolean; work?: ReturnType<typeof widgetWork> },
  /** 비우면 진짜 앱 잠금의 상태를 쓴다. */
  lock: "off",
  leave: () => {},
  cleared: () => {},
}));
vi.mock("expo-local-authentication", () => ({
  cancelAuthenticate: async () => undefined,
  authenticateAsync: async () => ({ success: true }),
}));
vi.mock("expo-modules-core", () => ({
  Platform: { OS: "android" },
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
            phone.cleared();
          },
        }
      : null,
}));
vi.mock("../lock/app-lock", async (original) => {
  const real = await original<typeof import("../lock/app-lock")>();
  return { ...real, getAppLock: () => (phone.lock ? { state: phone.lock } : real.getAppLock()) };
});
vi.mock("../platform/app-foreground", () => ({
  setAppLocked: () => {},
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
vi.mock("../settings/ai-consent", () => ({ promptAiConsent() {}, promptPageRevisionConsent() {} }));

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
const run = (runId: string, botId: string, groupId: string | null = null) => ({
  runId,
  botId,
  groupId,
  status: "waiting_input" as const,
});
/** 네이티브 시험(WidgetStateTest.kt)도 읽는 파일. 모양과 주소가 어긋나면 한쪽 시험이 실패한다. */
const shared = (name: string) => {
  const path = `../../modules/rakazo-home-widget/android/src/test/resources/${name}.json`;
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
};
const link = (botId: string) => `thread?spaceId=space-1&botId=${botId}&widget=1`;

describe("위젯에 보낼 것", () => {
  it("승인과 기다리는 봇을 한 번씩만 세고, 네이티브가 읽는 모양으로 보낸다", () => {
    const waiting = { cards: [card("run-1", "coder")], more: 2 };
    const bots = [
      bot("coder", { status: "waiting_input", updatedAt: "2026-12-24T09:00:00.000Z" }),
      bot("planner", { status: "running", threadStatus: "waiting_takeover", pinned: true }),
    ];
    const runs = [run("run-1", "coder"), { ...run("run-9", "idle"), status: "running" as const }];
    expect(widgetWork(waiting, runs, bots, 1766534400000)).toEqual(shared("work"));
  });

  it("다른 대화의 승인, 그룹의 질문, 도우미와 따로 한 질문을 빼놓지 않고 센다", () => {
    const bots = [bot("coder", { status: "waiting_input" })];
    const waitingOf = (cards: Waiting["cards"], runs: Parameters<typeof widgetWork>[1]) =>
      widgetWork({ cards, more: 0 }, runs, bots, 0).waiting;
    const side = card("run-1", "coder", { kind: "bot", sideThreadId: "side" });
    const group = card("run-2", "coder", { kind: "group", groupId: "group", name: "Team" });
    const asked = run("run-1", "coder");
    expect(waitingOf([side, group], [])).toEqual(["run-1", "run-2", "bot:coder"]);
    expect(waitingOf([], [run("run-1", "coder", "group")])).toEqual(["run-1", "bot:coder"]);
    expect(waitingOf([], [asked, run("run-2", "coder", "group")])).toEqual(["run-1", "run-2"]);
    expect(waitingOf([], [{ ...asked, sideThreadId: "side" }])).toEqual(["run-1", "bot:coder"]);
    expect(waitingOf([card("helper", "coder")], [asked])).toEqual(["helper", "run-1"]);
  });

  it("카드로 오지 않은 승인이 질문 목록에도 있으면 한 번만 센다", () => {
    const chat = { kind: "bot", sideThreadId: "side" } as const;
    const side = (runId: string) => ({ ...run(runId, "coder"), sideThreadId: "side" });
    const count = (over: Partial<Waiting>, ...runs: ReturnType<typeof side>[]) => {
      const waiting = { cards: [card("run-1", "coder", chat)], more: 1, ...over };
      const work = widgetWork(waiting, runs, [bot("coder")], 0);
      return work.waiting.length + work.more;
    };
    const further = { moreRunIds: ["run-2"] };
    expect(count(further, side("run-1"), side("run-2"))).toBe(2);
    // 외부 대화의 승인은 질문 목록에 없다. 다른 질문이 그 자리를 채우지 않는다.
    expect(count(further, side("run-1"), side("question"))).toBe(3);
    // 옛 서버는 수만 준다.
    expect(count({})).toBe(2);
  });

  it("승인이 없으면 기다리는 봇을, 그룹이나 곁가지에서만 물었으면 그곳을, 기다리는 것이 없으면 말 걸 봇만 연다", () => {
    const none = { cards: [], more: 0 };
    const idle = bot("idle");
    const recent = bot("recent", { updatedAt: "2026-12-24T09:00:00.000Z" });
    const asking = bot("asking", { status: "waiting_input" });
    expect(widgetWork(none, [], [idle, asking, recent], 0)).toMatchObject({
      open: link("asking"),
      talk: link("recent"),
    });
    expect(widgetWork(none, [], [idle, recent], 0)).toMatchObject({ open: null, waiting: [] });
    const asked = [run("group-run", "planner", "team")];
    expect(widgetWork(none, asked, [bot("planner")], 1766534400000)).toEqual(shared("group"));
    expect(widgetWork(none, asked, [asking], 0).open).toBe(link("asking"));
    const side = [{ ...run("side-run", "idle"), sideThreadId: "side" }];
    expect(widgetWork(none, side, [idle], 0).open).toBe(`${link("idle")}&sideThreadId=side`);
    expect(widgetWork(none, [], [], 0)).toMatchObject({ open: null, talk: null });
  });
});

describe("위젯 고치기", () => {
  const server = vi.fn<(procedure: string) => Promise<unknown>>();
  const answers: Record<string, unknown> = {
    "bots/list": [bot("coder", { status: "waiting_input" })],
    "runs/list": { runs: [] },
    "runs/approvals": { waiting: { cards: [], more: 0 } },
  };
  registerSessionDiskCache(clearQueries);

  beforeEach(async () => {
    Object.assign(phone, { placed: true, file: null, lock: "off", cleared: () => {} });
    server.mockReset().mockImplementation(async (procedure) => answers[procedure]);
    vi.stubGlobal("fetch", async (url: string) =>
      jsonResponse({ json: await server(String(url).split("/rpc/")[1]!) }),
    );
    await restoreSessionToken("session");
    await loadApiBase();
    setSelectedSpace("space-1");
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

  it("잠금을 켜는 사이에 앱을 나갔다 와도 제목이 되살아나지 않는다", async () => {
    phone.lock = "";
    await loadAppLock();
    const stop = await start();
    expect(phone.file?.titles).toBe(true);
    phone.cleared = () => phone.leave();
    vi.mocked(SecureStore.setItemAsync).mockImplementationOnce(async () => {
      phone.leave();
      await flush();
      // 저장한 직후 앱이 꺼지면 이 파일이 그대로 남는다.
      expect(phone.file?.titles).toBe(false);
    });
    await setAppLock("now");
    await setAppLock("off");
    stop();
  });

  it("화면이 확인할 일을 다시 읽으려고 끊어도 위젯은 답을 받는다", async () => {
    const screen = new QueryObserver(queryClient, rpcQuery("runs/approvals"));
    const close = screen.subscribe(() => {});
    const late = deferred<void>();
    server.mockImplementation(async (procedure) => {
      await late.promise;
      return answers[procedure];
    });
    const started = start();
    await vi.waitFor(() => expect(server).toHaveBeenCalledWith("runs/list"));
    const refreshed = refreshRpcQueries("runs/approvals");
    late.resolve();
    (await started)();
    await refreshed;
    close();
  });

  it("위젯의 답이 늦어도 화면은 기다리지 않고 확인할 일을 다시 읽는다", async () => {
    const screen = new QueryObserver(queryClient, rpcQuery("runs/approvals"));
    const close = screen.subscribe(() => {});
    await vi.waitFor(() => expect(screen.getCurrentResult().isSuccess).toBe(true));
    const late = deferred<void>();
    let asked = 0;
    server.mockImplementation(async (procedure) => {
      if (procedure === "runs/approvals" && ++asked === 1) await late.promise;
      return answers[procedure];
    });
    const started = start();
    await vi.waitFor(() => expect(asked).toBe(1));
    void refreshRpcQueriesAfterInFlight("runs/approvals");
    await vi.waitFor(() => expect(asked).toBe(2));
    late.resolve();
    (await started)();
    close();
  });

  it("떠난 공간에서 위젯이 읽던 것은 그만둔다", async () => {
    const reads: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_url: string, { signal }: { signal: AbortSignal }) => {
      reads.push(signal);
      return deferred<Response>().promise;
    });
    const stop = startHomeWidget();
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    removeSpaceQueries(["space-1"]);
    expect(reads.map((signal) => signal.aborted)).toEqual([true, true, true]);
    stop();
  });

  it("앞서 물은 답이 아직 오지 않았어도, 다시 나갈 때는 새로 묻는다", async () => {
    const stop = await start();
    const late = deferred<void>();
    server.mockImplementation(async (procedure) => {
      if (procedure !== "bots/list") return answers[procedure];
      await late.promise;
      return [bot("coder")];
    });
    phone.leave();
    await flush();
    server.mockImplementation(async (procedure) => answers[procedure]);
    phone.leave();
    await flush();
    late.resolve();
    await flush();
    expect(phone.file?.work?.waiting).toEqual(["bot:coder"]);
    stop();
  });

  it("읽기만 하고 답하지 않은 곁가지와 그룹의 질문도 센다", async () => {
    const read = [
      { ...run("side-run", "coder"), sideThreadId: "side" },
      run("group-run", "coder", "team"),
    ];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const procedure = String(url).split("/rpc/")[1]!;
      // 서버는 달라고 해야 읽은 질문을 준다(runs-list.postgres.test.ts).
      const runs = JSON.parse(String(init.body)).json?.readQuestions ? read : [];
      return jsonResponse({ json: procedure === "runs/list" ? { runs } : answers[procedure] });
    });
    const stop = startHomeWidget();
    await vi.waitFor(() =>
      expect(phone.file?.work?.waiting).toEqual(["side-run", "group-run", "bot:coder"]),
    );
    stop();
  });

  it("앱을 나갈 때 그사이 끝난 일을 뺀다", async () => {
    const stop = await start();
    server.mockImplementation(async (procedure) =>
      procedure === "bots/list" ? [bot("coder")] : answers[procedure],
    );
    phone.leave();
    await vi.waitFor(() => expect(phone.file?.work?.waiting).toEqual([]));
    stop();
  });

  it("앱을 다시 오간 뒤에 온 앞의 답은, 그사이 알림 통로가 더한 것을 지우지 않게 버린다", async () => {
    const stop = await start();
    const late = deferred<void>();
    server.mockImplementation(async (procedure) => {
      if (procedure !== "bots/list") return answers[procedure];
      await late.promise;
      return [bot("coder")];
    });
    phone.leave();
    await flush();
    server.mockRejectedValue(new Error("offline"));
    phone.leave();
    await flush();
    late.resolve();
    await flush();
    expect(phone.file?.work?.waiting).toEqual(["bot:coder"]);
    stop();
  });

  it("나갈 때 쓰는 일의 어느 틈에 로그아웃해도 바로 지우고, 다시 열어도 되살리지 않는다", async () => {
    for (let gap = 0; gap < 8; gap += 1) {
      await restoreSessionToken("session");
      const stop = await start();
      phone.leave();
      for (let turn = 0; turn < gap; turn += 1) await Promise.resolve();
      const signedOut = clearSessionToken();
      expect(phone.file, `${gap}번째 틈`).toBeNull();
      await signedOut;
      await flush();
      expect(phone.file, `${gap}번째 틈`).toBeNull();
      phone.leave();
      await flush();
      expect(phone.file, `${gap}번째 틈`).toBeNull();
      stop();
    }
  });

  it("서버가 로그인이나 공간을 거절하면 지우고, 다른 실패와 앞 공간의 늦은 거절에는 그대로 둔다", async () => {
    const stop = await start();
    const late = deferred<void>();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const inSpace1 = new Headers(init.headers).get("x-rakazo-space-id") === "space-1";
      // 하나는 먼저 다른 까닭으로 실패한다.
      const lost = inSpace1 && !String(url).endsWith("runs/approvals");
      if (lost) await late.promise;
      return rpcErrorResponse(lost ? 401 : 500, "ERROR", "failed");
    });
    phone.leave();
    await flush();
    setSelectedSpace("space-2");
    await flush();
    late.resolve();
    await flush();
    expect(phone.file).toEqual({ titles: true });
    setSelectedSpace("space-1");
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
    await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(6));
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
