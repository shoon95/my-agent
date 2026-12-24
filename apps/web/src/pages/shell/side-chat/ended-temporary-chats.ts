import { createRefreshCoalescer, errorCode, retry, settleWithTimeout } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { forgetUnsavedDrafts } from "../../../lib/composer/composer-draft";
import type { RpcClient } from "../../../lib/query/rpc";
import { sideChatChanges } from "../../../lib/query/space-changes";

type TemporaryChat = {
  /** 이 대화를 연 공간의 것. 다른 공간의 목록에는 이 대화가 없다. */
  rpc: Pick<RpcClient, "threads">;
  target: { botId: string; sideThreadId: string };
};
type OpenedChat = Pick<TemporaryChat, "rpc"> & {
  /** 이제 볼 수 없는 봇의 대화면 `botId`가 없다. */
  target: { botId: string | null; sideThreadId: string };
  /** 보고 있는 판에 끝났다고 알린다. 판을 닫으면 없다. */
  onEnded?: () => void;
  ended?: boolean;
};
export type Deletion = Pick<OpenedChat, "rpc" | "target">;

/** 이 탭에서 연 임시 대화. 판을 닫아도 쓰다 만 글은 탭에 남으므로, 끝났는지는 판 밖에서 본다. */
const opened = new Map<string, OpenedChat>();

/**
 * 답을 이만큼만 기다린다. 묻는 답이 오다 멈추면 다른 공간의 대화까지 더 묻지 못하고, 지우는 답이
 * 오지 않으면 닫을 수 없는 확인 창에 갇힌다.
 */
const ANSWER_MS = 10_000;
export const answerTime = () => ({ signal: AbortSignal.timeout(ANSWER_MS) });

const check = createRefreshCoalescer(() => {
  const spaces = new Set([...opened.values()].map(({ rpc }) => rpc));
  return Promise.all([...spaces].map(findEnded));
});

// 임시 대화나 그 본 대화를 지우거나, 24시간이 지나거나, 끊겼다 이어지면 온다.
sideChatChanges.addEventListener("change", () => void check.invalidate());

/** 판이 임시 대화를 보이기 시작할 때 부른다. 돌려준 함수는 판을 닫을 때 부른다. */
export function showTemporaryChat(shown: TemporaryChat & { onEnded: () => void }) {
  const chat: OpenedChat = { ...shown };
  opened.set(chat.target.sideThreadId, chat);
  return () => {
    chat.onEnded = undefined;
    if (chat.ended) forget(chat);
    else void check.invalidate();
  };
}

/** 판이 보이는 대화가 끝난 것 같을 때 서버에 확인한다. 보통 곁가지면 아무것도 하지 않는다. */
export async function checkTemporaryChat(sideThreadId: string): Promise<void> {
  if (opened.has(sideThreadId)) await check.invalidate();
}

/**
 * 임시 대화를 지운다. 여기서 지웠으면 참, 이미 끝난 대화였으면 거짓이다. 그 밖에는 던진다. 대화가
 * 남았는데 지워진 것으로 보이면 안 된다.
 */
export async function deleteTemporaryChat({ rpc, target }: Deletion): Promise<boolean> {
  const { sideThreadId } = target;
  // 상한일 때의 목록에서 고른 대화는 이 탭에서 연 적이 없을 수 있다.
  const chat: OpenedChat = opened.get(sideThreadId) ?? { rpc, target };
  try {
    const answer = await rpc.threads.closeTemporaryChat({ sideThreadId }, answerTime());
    // 프록시의 로그인 화면은 200으로 와서 실패로 보이지 않지만 지운 것도 아니다.
    if (!answer?.ok) throw new Error();
    return true;
  } catch (error) {
    // 확인은 여러 번 물어 오래 걸릴 수 있다. 늦게 끝난 것을 알면 판에 알린다.
    if (errorCode(error) === "NOT_FOUND") {
      if (!opened.has(sideThreadId)) opened.set(sideThreadId, chat);
      await settleWithTimeout(checkTemporaryChat(sideThreadId), ANSWER_MS);
    }
    if (chat.ended) return false;
    throw error;
  }
}

/**
 * 끝난 대화를 찾는다. 열어 둔 판에는 끝났다고 알리고, 닫은 판에 쓰다 만 글은 앱의 자동 새로 고침만
 * 미루므로 치운다. 열어 둔 판의 글은 사람이 보고 있으므로 판을 닫을 때 치운다.
 *
 * 없는 대화라는 답으로 정하지 않는다. 봇의 대화 방식이 바뀌어 잠깐 볼 수 없거나 프록시가 404를
 * 줘도 그렇게 보인다. 볼 수 없는 것까지 모두 담은 목록을 받았고, 거기에 없을 때만 끝난 것이다. 몇
 * 번 물어도 답이 없으면 다음 소식에 다시 묻는다.
 */
async function findEnded(rpc: TemporaryChat["rpc"]) {
  // 묻는 동안 연 대화는 살아 있어도 그 답에 없다.
  const asked = [...opened.values()].filter((chat) => chat.rpc === rpc && !chat.ended);
  if (!asked.length) return;
  const asking = retry(() => rpc.threads.temporaryChats(undefined, answerTime()), { attempts: 5 });
  const open = await bestEffort("read open temporary chats", asking);
  // 프록시의 로그인 화면은 200으로 와서 실패로 보이지 않지만 목록도 아니다.
  if (!Array.isArray(open)) return;
  for (const chat of asked) {
    const { sideThreadId } = chat.target;
    // 그새 판을 다시 열었으면 새로 적혀 있다. 그 판이 다시 확인한다.
    if (opened.get(sideThreadId) !== chat) continue;
    if (open.some(({ id }) => id === sideThreadId)) continue;
    chat.ended = true;
    if (chat.onEnded) chat.onEnded();
    else forget(chat);
  }
}

function forget(chat: OpenedChat) {
  const { botId, sideThreadId } = chat.target;
  if (opened.get(sideThreadId) !== chat) return;
  opened.delete(sideThreadId);
  if (botId) forgetUnsavedDrafts({ botId, sideThreadId });
}
