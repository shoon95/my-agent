import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useChat } from '@/features/chat/chat';
import { type Handoff, type HandoffInput, handoffsApi } from './api';
import { errorCode, handoffError, inputGone, inputQueue } from './input';
import { isHandoff, screenHandoffs, threadHandoffs } from './state';

export type { Handoff } from './api';

export const openHandoff = (id: number) => router.push({ pathname: '/handoff/[id]', params: { id: String(id) } });

/** 잡기·거절·돌려주기. 응답(바뀐 넘겨받기)은 공유 상태에 넣는다. 보내는 동안 다시 누르면 무시한다. */
export function useHandoffAction(id: number) {
  const { token } = useAuth();
  const { dispatch, epoch } = useChat();
  const [sending, setSending] = useState<'start' | 'deny' | 'done' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const run = useCallback(
    async (what: 'start' | 'deny' | 'done'): Promise<Handoff | null> => {
      if (!token || busy.current) return null;
      busy.current = true;
      setSending(what);
      setError(null);
      const at = epoch();
      try {
        const { handoff } = await handoffsApi[what](token, id);
        dispatch({ type: 'handoffs', epoch: at, handoffs: [handoff] });
        return handoff;
      } catch (e) {
        setError(handoffError(errorCode(e)));
        // 이미 끝났으면(다른 기기, 시간 지남) 최근 상태를 읽어 카드가 그 상태를 보이게 한다.
        await handoffsApi.list(token).then(({ handoffs }) => dispatch({ type: 'handoffs', epoch: at, handoffs: handoffs.filter((h) => h.id === id) }), () => {});
        return null;
      } finally {
        busy.current = false;
        setSending(null);
      }
    },
    [token, id, epoch, dispatch],
  );

  /** 잡는다. open이면 넘겨받기 화면을 연다(이미 그 화면이면 열지 않는다). */
  const start = useCallback(
    async (open = true) => {
      const h = await run('start');
      if (open && h?.status === 'active') openHandoff(h.id);
    },
    [run],
  );

  return { start, deny: () => run('deny'), done: () => run('done'), sending, error };
}

/** 넘겨받기 하나. 상태에 없으면(알림으로 바로 열었을 때) 목록을 읽어 넣는다. */
export function useHandoff(id: number | null): { handoff: Handoff | null; missing: boolean } {
  const { token } = useAuth();
  const { state, dispatch } = useChat();
  const handoff = id === null ? null : (state.handoffs[id] ?? null);
  const [missing, setMissing] = useState(false);
  const at = state.epoch;
  useEffect(() => {
    if (!token || id === null || handoff) return;
    let alive = true;
    handoffsApi.list(token).then(
      ({ handoffs }) => {
        const found = handoffs.filter((h) => h.id === id);
        dispatch({ type: 'handoffs', epoch: at, handoffs: found });
        if (alive) setMissing(!found.length);
      },
      () => alive && setMissing(true),
    );
    return () => {
      alive = false;
    };
  }, [token, id, handoff, at, dispatch]);
  return { handoff, missing: !handoff && missing };
}

export function useThreadHandoffs(botId: string) {
  const { state } = useChat();
  return useMemo(() => threadHandoffs(state.handoffs, botId), [state.handoffs, botId]);
}

export function useScreenHandoffs() {
  const { state } = useChat();
  return useMemo(() => screenHandoffs(state.handoffs), [state.handoffs]);
}

/**
 * 조작 중인 넘겨받기에 입력을 보낸다. 순서대로 하나씩 보낸다(누름과 글이 뒤바뀌지 않게).
 * 응답(무입력 시간이 다시 시작된 넘겨받기)은 공유 상태에 넣는다. 입력 글은 보낸 뒤 남기지 않는다.
 */
export function useHandoffInput(id: number | null) {
  const { token } = useAuth();
  const { dispatch, epoch } = useChat();
  const [error, setError] = useState<string | null>(null);
  const queue = useRef(inputQueue());
  /** 이 넘겨받기의 지금 상태를 다시 읽는다(조작이 이미 끝났을 때 끝난 화면으로 바꾸려고). */
  const reload = useCallback(() => {
    if (!token || id === null) return;
    const at = epoch();
    handoffsApi.list(token).then(
      ({ handoffs }) => dispatch({ type: 'handoffs', epoch: at, handoffs: handoffs.filter((h) => h.id === id) }),
      () => {},
    );
  }, [token, id, epoch, dispatch]);
  const send = useCallback(
    (input: HandoffInput) => {
      if (!token || id === null) return;
      queue.current.push(async () => {
        const at = epoch();
        try {
          const { handoff } = await handoffsApi.input(token, id, input);
          dispatch({ type: 'handoffs', epoch: at, handoffs: [handoff] });
          setError(null);
          return true;
        } catch (e) {
          const code = errorCode(e);
          setError(handoffError(code));
          if (inputGone(code)) reload();
          return false;
        }
      });
    },
    [token, id, epoch, dispatch, reload],
  );
  /** 보낸 입력이 모두 끝날 때까지 기다리고, 모두 닿았는지 돌려준다(돌려주기가 마지막 입력보다 먼저 가거나 실패를 모른 채 가지 않게). */
  const flush = useCallback(() => queue.current.flush(), []);
  /** 화면 SSE의 end로 받은 넘겨받기를 상태에 넣는다. */
  const ended = useCallback((h: unknown) => {
    if (isHandoff(h)) dispatch({ type: 'handoffs', epoch: epoch(), handoffs: [h] });
  }, [dispatch, epoch]);
  /** 줄에서 기다리는 입력을 버린다. */
  const cancel = useCallback(() => queue.current.cancel(), []);
  return { send, ended, reload, flush, cancel, error, setError };
}
