import type { RpcOutput } from "@rakazo/contracts";
import { isRunWaitingOnUser, isUnauthorizedError } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { selectedSpaceId, subscribeSpaceSelection } from "../api/api";
import {
  currentSessionGeneration,
  registerSessionDiskCache,
  sessionOnlyInMemory,
  snapshotSessionToken,
} from "../api/session";
import { getAppLock } from "../lock/app-lock";
import { homeWidget } from "../native/home-widget";
import { subscribeAppState } from "../platform/app-foreground";
import { queryClient, rpcQuery } from "../query/query";

type Waiting = RpcOutput<"runs/approvals">["waiting"];
type Run = Pick<
  RpcOutput<"runs/list">["runs"][number],
  "runId" | "botId" | "groupId" | "sideThreadId" | "status"
>;
type Bot = Pick<
  RpcOutput<"bots/list">[number],
  "id" | "spaceId" | "pinned" | "status" | "threadStatus" | "updatedAt"
>;

// 로그아웃, 계정 전환, 서버 변경, 서버가 로그인을 거절한 때가 모두 여기를 지난다.
registerSessionDiskCache(() => homeWidget?.clear());

const chatLink = (bot: Bot | undefined) =>
  bot
    ? `thread?${new URLSearchParams({ spaceId: bot.spaceId, botId: bot.id, widget: "1" })}`
    : null;

const isAsking = (bot: Bot) => isRunWaitingOnUser(bot.threadStatus ?? bot.status);

/**
 * 위젯의 "확인할 일"과 "말 걸기". `at`은 서버에 물은 시각이다. `runs`는 앱을 닫은 동안 알림 통로가
 * 보는 목록과 같다. 함께 세지 않으면 그룹의 질문이 앱을 열 때 빠지고 닫으면 다시 나온다.
 */
export function widgetWork({ cards, more }: Waiting, runs: Run[], bots: Bot[], at: number) {
  const asked = runs.filter((run) => isRunWaitingOnUser(run.status));
  // 목록에는 읽지 않은 질문만 있다. 읽고 답하지 않은 것은 봇의 상태로 세고, 이미 센 봇은 뺀다.
  const counted = new Set([
    ...cards.flatMap(({ bot, chat }) =>
      chat.kind === "bot" && !chat.sideThreadId ? [bot.id] : [],
    ),
    ...asked.flatMap((run) => (run.groupId || run.sideThreadId ? [] : [run.botId])),
  ]);
  const [favorite] = [...bots].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
  );
  return {
    spaceId: bots[0]?.spaceId ?? "",
    waiting: [
      ...new Set([
        ...cards.map(({ message }) => message.runId ?? message.id),
        ...asked.map((run) => run.runId),
      ]),
      ...bots.filter((bot) => isAsking(bot) && !counted.has(bot.id)).map((bot) => `bot:${bot.id}`),
    ],
    more,
    at,
    open: cards.length + more ? "pending-approvals" : chatLink(bots.find(isAsking)),
    talk: chatLink(favorite),
  };
}

let latest = 0;

async function refresh(widget: NonNullable<typeof homeWidget>) {
  const turn = ++latest;
  const generation = currentSessionGeneration();
  const session = await snapshotSessionToken();
  if (!session.ok || generation !== currentSessionGeneration()) return;
  if (!session.value || sessionOnlyInMemory()) return widget.clear();
  await widget.show(getAppLock().state === "off");
  if (!(await widget.placed())) return;
  const at = Date.now();
  const spaceId = selectedSpaceId();
  // 이 읽기는 거절당해도 로그아웃시키지 않는다. 로그인이나 공간을 잃은 위젯은 여기서 지운다.
  const read = <T>(query: Promise<T>) =>
    query.catch(async (error) => {
      if (isUnauthorizedError(error) && spaceId === selectedSpaceId()) await widget.clear();
      throw error;
    });
  // 답을 기다리는 동안 로그인이나 공간이 바뀌면 읽기가 스스로 실패해, 늦은 답이 남지 않는다.
  const [approvals, active, bots] = await Promise.all([
    read(queryClient.fetchQuery({ ...rpcQuery("runs/approvals"), staleTime: 0 })),
    read(
      queryClient.fetchQuery({
        ...rpcQuery("runs/list", { filter: "active", sideChats: true }),
        staleTime: 0,
      }),
    ),
    read(queryClient.fetchQuery({ ...rpcQuery("bots/list"), staleTime: 0 })),
  ]);
  // 그사이 앱을 다시 오갔으면 그때의 것이 맞다. 늦게 쓰면 알림 통로가 더한 작업을 지운다.
  if (turn !== latest) return;
  await widget.setWork(JSON.stringify(widgetWork(approvals.waiting, active.runs, bots, at)));
}

/** 앱을 열 때와 나갈 때 위젯을 고친다. 앱을 쓰는 동안 바뀐 것과 앱 잠금은 나갈 때 맞춘다. */
export function startHomeWidget(): () => void {
  if (!homeWidget) return () => undefined;
  const widget = homeWidget;
  const update = () => void bestEffort("refresh home widget", refresh(widget));
  const unsubscribeState = subscribeAppState(update);
  const unsubscribeSpace = subscribeSpaceSelection(() => {
    void widget.clear();
    update();
  });
  update();
  return () => {
    unsubscribeState();
    unsubscribeSpace();
  };
}
