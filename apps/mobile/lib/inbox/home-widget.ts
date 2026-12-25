import type { RpcOutput } from "@rakazo/contracts";
import { isRunWaitingOnUser, isUnauthorizedError } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import type { QueryFunction, QueryKey } from "@tanstack/react-query";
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
type RunRow = RpcOutput<"runs/list">["runs"][number];
type Chat = Pick<RunRow, "botId" | "groupId" | "sideThreadId">;
type Run = Chat & Pick<RunRow, "runId" | "status">;
type Bot = Pick<
  RpcOutput<"bots/list">[number],
  "id" | "spaceId" | "pinned" | "status" | "threadStatus" | "updatedAt"
>;

// 로그아웃, 계정 전환, 서버 변경, 서버가 로그인을 거절한 때가 모두 여기를 지난다.
registerSessionDiskCache(() => homeWidget?.clear());

/** 알림 통로도 같은 주소를 만든다(WidgetState.kt). */
const chatLink = (spaceId: string, { botId, groupId, sideThreadId }: Chat) =>
  groupId
    ? `group-thread?${new URLSearchParams({ spaceId, groupId })}`
    : `thread?${new URLSearchParams({ spaceId, botId, widget: "1", ...(sideThreadId && { sideThreadId }) })}`;

const isAsking = (bot: Bot) => isRunWaitingOnUser(bot.threadStatus ?? bot.status);

/**
 * 위젯의 "확인할 일"과 "말 걸기". `at`은 서버에 물은 시각이다. `runs`는 앱을 닫은 동안 알림 통로가
 * 보는 목록에 읽고 답하지 않은 질문을 더한 것이다. 둘 다 작업 번호로 세어, 앱이 센 것을 알림 통로가 또
 * 더하지 않는다.
 */
export function widgetWork(
  { cards, more, moreRunIds }: Waiting,
  runs: Run[],
  bots: Bot[],
  at: number,
) {
  const asked = runs.filter((run) => isRunWaitingOnUser(run.status));
  // 옛 서버는 읽지 않은 질문만 준다. 목록에 없는 것은 봇의 상태로 세고, 이미 센 봇은 뺀다.
  const counted = new Set([
    ...cards.flatMap(({ bot, chat }) =>
      chat.kind === "bot" && !chat.sideThreadId ? [bot.id] : [],
    ),
    ...asked.flatMap((run) => (run.groupId || run.sideThreadId ? [] : [run.botId])),
  ]);
  const [favorite] = [...bots].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
  );
  const spaceId = bots[0]?.spaceId ?? "";
  const asking = bots.find(isAsking);
  // 그룹이나 곁가지에서만 물었으면 기다리는 봇이 없다.
  const chat = asking ? { botId: asking.id, groupId: null } : asked[0];
  return {
    spaceId,
    waiting: [
      ...new Set([
        ...cards.map(({ message }) => message.runId ?? message.id),
        ...asked.map((run) => run.runId),
        ...(moreRunIds ?? []),
      ]),
      ...bots.filter((bot) => isAsking(bot) && !counted.has(bot.id)).map((bot) => `bot:${bot.id}`),
    ],
    // 옛 서버는 카드로 오지 않은 승인을 수로만 준다.
    more: moreRunIds ? 0 : more,
    at,
    open: cards.length + more ? "pending-approvals" : chat ? chatLink(spaceId, chat) : null,
    talk: favorite ? chatLink(spaceId, { botId: favorite.id, groupId: null }) : null,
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
  // 번번이 따로 묻는다. 화면과 나눠 쓰면 화면이 다시 읽으려고 끊을 때 답을 잃고, 앞서 물은 것과
  // 나눠 쓰면 옛 답을 지금 것으로 적는다. 무엇을 읽는지는 한 칸에 묶어, 이름으로 다시 읽는 쪽이 이
  // 읽기를 화면의 것으로 세어 기다리지 않게 한다. 앞의 세 칸은 떠난 공간의 읽기를 그만둘 때 본다.
  const read = <T>({ queryKey, queryFn }: { queryKey: QueryKey; queryFn: QueryFunction<T> }) =>
    queryClient
      .fetchQuery({
        queryKey: [...queryKey.slice(0, 3), "widget", turn, queryKey.slice(3)],
        queryFn,
        gcTime: 0,
      })
      .catch(async (error) => {
        // 이 읽기는 거절당해도 로그아웃시키지 않는다. 로그인이나 공간을 잃은 위젯은 여기서 지운다.
        if (isUnauthorizedError(error) && spaceId === selectedSpaceId()) await widget.clear();
        throw error;
      });
  // 답을 기다리는 동안 로그인이나 공간이 바뀌면 읽기가 스스로 실패해, 늦은 답이 남지 않는다.
  const [approvals, active, bots] = await Promise.all([
    read(rpcQuery("runs/approvals")),
    read(rpcQuery("runs/list", { filter: "active", sideChats: true, readQuestions: true })),
    read(rpcQuery("bots/list")),
  ]);
  // 그사이 앱을 다시 오가거나 공간을 바꿨으면 그때의 것이 맞다. 늦게 쓰면 알림 통로가 더한 작업을
  // 지운다. 기다리는 일이 더 끼지 않게 쓰기 바로 앞에서 본다.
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
