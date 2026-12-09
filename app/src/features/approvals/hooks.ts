import { useCallback, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/auth';
import { useChat } from '@/features/chat/chat';
import { ApiError } from '@/shared/api/client';
import { useLoad } from '@/shared/useLoad';
import { handoffsApi } from '@/features/browser/api';
import { pendingHandoffs } from '@/features/browser/state';
import { loginsApi } from '@/features/logins/api';
import { pendingLogins } from '@/features/logins/state';
import { approvalsApi, type Decision } from './api';
import { pendingApprovals, settledApprovals, threadApprovals } from './state';

/** 승인 하나에 답한다. 보내는 동안 다시 누르면 무시한다. */
export function useDecide(id: number) {
  const { token } = useAuth();
  const { dispatch, epoch } = useChat();
  const [sending, setSending] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 상태가 다시 그려지기 전에 두 번 눌려도 한 번만 보내도록 ref로 막는다.
  const busy = useRef(false);

  const decide = useCallback(
    async (decision: Decision) => {
      if (!token || busy.current) return;
      busy.current = true;
      setSending(decision);
      setError(null);
      const at = epoch();
      try {
        const { approval } = await approvalsApi.decide(token, id, decision);
        dispatch({ type: 'approvals', epoch: at, approvals: [approval] });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'already_decided') {
          // 다른 기기에서 답했거나 만료됐다. 최근 목록을 읽어 정해진 상태를 보인다.
          setError('이미 처리된 요청이에요.');
          await approvalsApi.list(token, { limit: 200 }).then(
            ({ approvals }) => dispatch({ type: 'approvals', epoch: at, approvals }),
            () => {},
          );
        } else {
          setError(e instanceof ApiError ? e.message : '보내지 못했어요. 다시 눌러 주세요.');
        }
      } finally {
        busy.current = false;
        setSending(null);
      }
    },
    [token, id, dispatch, epoch],
  );

  return { decide, sending, error };
}

/**
 * 승인 화면: 기다리는 요청과 지난 요청. 화면을 열 때, 다시 불러오기를 누를 때, 이벤트 채널이 reset될 때 최근 목록을 읽는다.
 * reset(epoch가 오름) 직전에 보낸 읽기는 reducer가 버리므로, epoch가 바뀌면 그 epoch로 다시 읽어야 목록이 비지 않는다.
 */
export function useApprovalList() {
  const { token } = useAuth();
  const { state, dispatch } = useChat();
  const at = state.epoch;
  const load = useCallback(() => {
    if (!token) return Promise.reject(new Error('로그인 필요'));
    // 로그인 요청은 상태와 상관없이 최근 것을 다시 읽는다(다른 기기에서 답했거나 끝난 것도 반영한다).
    // 처음 보는 끝난 요청은 seen이 아니라 카드로 끼어들지 않는다. 로그인 요청 읽기 실패는 결과의 loginsFailed로 따로 알린다
    // (useLoad가 늦게 온 이전 읽기의 결과를 버리므로 실패 표시도 마지막 읽기를 따른다).
    return Promise.all([
      approvalsApi.list(token, { limit: 50 }).then(({ approvals }) => dispatch({ type: 'approvals', epoch: at, approvals })),
      loginsApi
        .list(token, { limit: 50 })
        .then(({ requests }) => {
          dispatch({ type: 'logins', epoch: at, requests });
          return false;
        })
        .catch(() => true),
      // 넘겨받기는 열린 것만 다시 읽는다(끝난 것은 이벤트와 응답으로 이미 들고 있다). 두 목록은 따로 반영하고,
      // 하나라도 못 읽으면 handoffsFailed로 알린다(승인 목록 실패와 따로).
      Promise.all(
        (['pending', 'active'] as const).map((status) =>
          handoffsApi.list(token, status).then(
            ({ handoffs }) => {
              dispatch({ type: 'handoffs', epoch: at, handoffs });
              return false;
            },
            () => true,
          ),
        ),
      ).then((r) => r.includes(true)),
    ]).then(([, loginsFailed, handoffsFailed]) => ({ loginsFailed, handoffsFailed }));
  }, [token, dispatch, at]);
  const { data, loading, failed, reload } = useLoad(load);
  // 로그인 요청 목록만 못 읽었을 때. 승인 목록 실패와 따로 알리고, 이때는 찾는 로그인 요청이 "없다"고 하지 않는다.
  const loginsFailed = data?.loginsFailed ?? false;
  const handoffsFailed = data?.handoffsFailed ?? false;
  const pending = useMemo(() => pendingApprovals(state.approvals), [state.approvals]);
  const settled = useMemo(() => settledApprovals(state.approvals), [state.approvals]);
  return { pending, settled, loading, failed, loginsFailed, handoffsFailed, reload };
}

/** 기다리는 승인·로그인·브라우저 도움 요청 수(첫 화면 배지) */
export function usePendingApprovalCount(): number {
  const { state } = useChat();
  return useMemo(
    () => pendingApprovals(state.approvals).length + pendingLogins(state.logins).length + pendingHandoffs(state.handoffs).length,
    [state.approvals, state.logins, state.handoffs],
  );
}

/** 봇 대화에 보일 승인 */
export function useThreadApprovals(botId: string) {
  const { state } = useChat();
  return useMemo(() => threadApprovals(state.approvals, botId), [state.approvals, botId]);
}
