import type { RpcOutput } from "@rakazo/contracts";
import { isRunWaitingOnUser } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { subscribeSpaceSelection } from "../api/api";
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

/** 위젯의 "확인할 일"과 "말 걸기". `at`은 서버에 물은 시각이다. */
export function widgetWork({ cards, more }: Waiting, bots: Bot[], at: number) {
  // 봇과의 대화에 승인이 뜨면 그 봇도 기다리는 중이다. 두 번 세지 않는다.
  const asked = new Set(
    cards.flatMap(({ bot, chat }) => (chat.kind === "bot" && !chat.sideThreadId ? [bot.id] : [])),
  );
  const asking = bots.filter(
    (bot) => isRunWaitingOnUser(bot.threadStatus ?? bot.status) && !asked.has(bot.id),
  );
  const [favorite] = [...bots].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
  );
  return {
    spaceId: bots[0]?.spaceId ?? "",
    waiting: [
      ...cards.map(({ message }) => message.runId ?? message.id),
      ...asking.map((bot) => `bot:${bot.id}`),
    ],
    more,
    at,
    open: cards.length + more ? "pending-approvals" : chatLink(asking[0]),
    talk: chatLink(favorite),
  };
}

async function refresh(widget: NonNullable<typeof homeWidget>) {
  const generation = currentSessionGeneration();
  const session = await snapshotSessionToken();
  if (!session.ok || generation !== currentSessionGeneration()) return;
  if (!session.value || sessionOnlyInMemory()) return widget.clear();
  await widget.show(getAppLock().state === "off");
  if (!(await widget.placed())) return;
  const at = Date.now();
  // 답을 기다리는 동안 로그인이나 공간이 바뀌면 읽기가 스스로 실패해, 늦은 답이 남지 않는다.
  const [approvals, bots] = await Promise.all([
    queryClient.fetchQuery({ ...rpcQuery("runs/approvals"), staleTime: 0 }),
    queryClient.fetchQuery({ ...rpcQuery("bots/list"), staleTime: 0 }),
  ]);
  await widget.setWork(JSON.stringify(widgetWork(approvals.waiting, bots, at)));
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
