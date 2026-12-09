import { useCallback, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useChat } from '@/features/chat/chat';
import { type LoginRequest, loginsApi } from './api';
import { answerError, emptyForm, type LoginForm, sendAnswer } from './form';
import { pendingLogins, screenLogins, threadLogins } from './state';

/**
 * 로그인 카드 하나의 입력과 보내기·거절. 입력값은 이 훅의 지역 상태에만 있고, 보내기를 누르면 서버로 보내기 전에 비운다.
 * 상태(useChat)에는 서버가 돌려준 요청(값 없음)만 넣는다.
 */
export function useLoginAnswer(r: LoginRequest) {
  const { token } = useAuth();
  const { dispatch, epoch } = useChat();
  const [form, setForm] = useState<LoginForm>(emptyForm);
  const [sending, setSending] = useState<'answer' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 다시 그려지기 전에 두 번 눌려도 한 번만 보낸다.
  const busy = useRef(false);

  const set = useCallback(<K extends keyof LoginForm>(key: K, value: LoginForm[K]) => setForm((f) => ({ ...f, [key]: value })), []);

  /** 끝난 요청이면(다른 기기에서 답함 등) 최근 상태를 읽어 카드가 그 상태를 보이게 한다. */
  const refresh = useCallback(
    async (at: number) => {
      if (!token) return;
      await loginsApi.list(token, { limit: 50 }).then(
        ({ requests }) => dispatch({ type: 'logins', epoch: at, requests: requests.filter((x) => x.id === r.id) }),
        () => {},
      );
    },
    [token, dispatch, r.id],
  );

  const send = useCallback(async () => {
    if (!token || busy.current) return;
    busy.current = true;
    setSending('answer');
    setError(null);
    const at = epoch();
    // 값이 든 form은 여기서만 읽는다. 보내기 전에 비우고(clear), 오류 글에는 값을 넣지 않는다.
    const res = await sendAnswer(r, form, {
      answer: (id, body) => loginsApi.answer(token, id, body),
      clear: () => setForm((f) => ({ ...emptyForm, save: f.save })),
      received: (request) => dispatch({ type: 'logins', epoch: at, requests: [request] }),
    });
    if (res) {
      setError(res.error);
      if (res.code === 'secrets_unavailable') setForm((f) => ({ ...f, save: 'session' }));
      if (res.code === 'already_decided') await refresh(at);
    }
    busy.current = false;
    setSending(null);
  }, [token, r, form, epoch, dispatch, refresh]);

  const deny = useCallback(async () => {
    if (!token || busy.current) return;
    busy.current = true;
    setSending('deny');
    setError(null);
    setForm(emptyForm);
    const at = epoch();
    try {
      const { request } = await loginsApi.deny(token, r.id);
      dispatch({ type: 'logins', epoch: at, requests: [request] });
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : null;
      setError(answerError(code));
      if (code === 'already_decided') await refresh(at);
    } finally {
      busy.current = false;
      setSending(null);
    }
  }, [token, r.id, epoch, dispatch, refresh]);

  return { form, set, send, deny, sending, error };
}

/** 봇 대화에 보일 로그인 요청 */
export function useThreadLogins(botId: string) {
  const { state } = useChat();
  return useMemo(() => threadLogins(state.logins, botId), [state.logins, botId]);
}

/** 승인 화면에 보일 로그인 요청 */
export function useScreenLogins() {
  const { state } = useChat();
  return useMemo(() => screenLogins(state.logins), [state.logins]);
}

/** 기다리는 로그인 요청 수 */
export function usePendingLoginCount(): number {
  const { state } = useChat();
  return useMemo(() => pendingLogins(state.logins).length, [state.logins]);
}
