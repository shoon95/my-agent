import { useCallback, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { errorCode } from '@/features/browser/input';
import { useChat } from '@/features/chat/chat';
import { asksApi } from './api';
import { askError, threadAsks } from './state';

export type { Ask } from './api';

/** 버튼 하나를 골라 답한다. 응답(답한 카드)은 공유 상태에 넣는다. 보내는 동안 다시 누르면 무시한다. */
export function useAskAnswer(id: number, botId: string) {
  const { token } = useAuth();
  const { dispatch, epoch } = useChat();
  /** 보내는 중인 버튼 번호 */
  const [sending, setSending] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const answer = useCallback(
    async (choice: number) => {
      if (!token || busy.current) return;
      busy.current = true;
      setSending(choice);
      setError(null);
      const at = epoch();
      try {
        const { ask } = await asksApi.answer(token, id, choice);
        dispatch({ type: 'asks', epoch: at, asks: [ask] });
      } catch (e) {
        setError(askError(errorCode(e)));
        // 이미 답했거나 만료됐으면(다른 기기, 시간 지남) 최근 상태를 읽어 카드가 그 상태를 보이게 한다.
        await asksApi.list(token, { botId }).then(({ asks }) => dispatch({ type: 'asks', epoch: at, asks: asks.filter((a) => a.id === id) }), () => {});
      } finally {
        busy.current = false;
        setSending(null);
      }
    },
    [token, id, botId, epoch, dispatch],
  );
  return { answer, sending, error };
}

export function useThreadAsks(botId: string) {
  const { state } = useChat();
  return useMemo(() => threadAsks(state.asks, botId), [state.asks, botId]);
}
