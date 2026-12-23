import { createRefreshCoalescer, retry } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { forgetUnsavedDrafts } from "../../../lib/composer/composer-draft";
import type { RpcClient } from "../../../lib/query/rpc";
import { sideChatChanges } from "../../../lib/query/space-changes";

type OpenedChat = {
  /** 이 대화를 연 공간의 것. 다른 공간의 목록에는 이 대화가 없다. */
  rpc: Pick<RpcClient, "threads">;
  target: { botId: string; sideThreadId: string };
  shown: boolean;
};

/** 이 탭에서 연 임시 대화. 판을 닫아도 쓰다 만 글은 탭에 남으므로, 끝났는지는 판 밖에서 본다. */
const opened = new Map<string, OpenedChat>();

/** 답이 오다 멈추면 다른 공간의 대화까지 더 묻지 못하므로, 이만큼 기다리고 다시 묻는다. */
const ANSWER_MS = 10_000;

const check = createRefreshCoalescer(() => {
  const spaces = new Set([...opened.values()].map(({ rpc }) => rpc));
  return Promise.all([...spaces].map(forgetEnded));
});

// 임시 대화나 그 본 대화를 지우거나, 24시간이 지나거나, 끊겼다 이어지면 온다.
sideChatChanges.addEventListener("change", () => void check.invalidate());

/** 판이 임시 대화를 보이기 시작할 때 부른다. 돌려준 함수는 판을 닫을 때 부른다. */
export function showTemporaryChat({ rpc, target }: Omit<OpenedChat, "shown">) {
  const chat = { rpc, target, shown: true };
  opened.set(target.sideThreadId, chat);
  return () => {
    chat.shown = false;
    void check.invalidate();
  };
}

/**
 * 끝난 대화에 남은 글은 앱의 자동 새로 고침만 미루므로 치운다. 열어 둔 판의 글은 사람이 보고
 * 있으므로 판을 닫을 때 치운다.
 *
 * 없는 대화라는 답으로 정하지 않는다. 봇의 대화 방식이 바뀌어 잠깐 볼 수 없거나 프록시가 404를
 * 줘도 그렇게 보인다. 볼 수 없는 것까지 모두 담은 목록을 받았고, 거기에 없을 때만 치운다. 몇 번
 * 물어도 답이 없으면 다음 소식에 다시 묻는다.
 */
async function forgetEnded(rpc: OpenedChat["rpc"]) {
  // 묻는 동안 연 대화는 살아 있어도 그 답에 없다.
  const closed = [...opened.values()].filter((chat) => chat.rpc === rpc && !chat.shown);
  if (!closed.length) return;
  const ask = () =>
    rpc.threads.temporaryChats(undefined, { signal: AbortSignal.timeout(ANSWER_MS) });
  const asking = retry(ask, { attempts: 5 });
  const open = await bestEffort("read open temporary chats", asking);
  // 프록시의 로그인 화면은 200으로 와서 실패로 보이지 않지만 목록도 아니다.
  if (!Array.isArray(open)) return;
  for (const chat of closed) {
    const { sideThreadId } = chat.target;
    // 그새 판을 다시 열었으면 새로 적혀 있다. 그 판을 닫을 때 다시 본다.
    if (opened.get(sideThreadId) !== chat) continue;
    if (open.some(({ id }) => id === sideThreadId)) continue;
    opened.delete(sideThreadId);
    forgetUnsavedDrafts(chat.target);
  }
}
